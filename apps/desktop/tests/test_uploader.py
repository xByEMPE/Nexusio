import json
import shutil
import threading
from pathlib import Path

import pytest
from PIL import Image
from postgrest.exceptions import APIError

from nexus_desktop.domain.media import sha256_file
from nexus_desktop.domain.wtg_folder import scan_wtg
from nexus_desktop.nexus import uploader
from nexus_desktop.nexus.manifest import validate
from nexus_desktop.nexus.projects import (STORAGE_REJECTED_TEXT, Asset, InspectionClosed, InspectionDeleting,
                                          InspectionError, InspectionLocked, Project, ServerRejected,
                                          UploadNotAllowed)
from nexus_desktop.nexus.session import SessionLost
from nexus_desktop.nexus.uploader import PhotoInfo, StripInput, UploadPlan, upload_inspection
from nexus_desktop.storage.local_index import INDEX_NAME, LocalIndex
from tests.conftest import FakeAppSession, FakeClient, FakeTus

ORG = "11111111-1111-4111-8111-111111111111"
PROJECT = "22222222-2222-4222-8222-222222222222"
INSP = "33333333-3333-4333-8333-333333333333"
ASSET = "44444444-4444-4444-8444-444444444444"
PHOTOS = {
    "Blade A/LE/a1.jpg": (255, 0, 0), "Blade A/LE/a2.jpg": (0, 255, 0), "Blade A/TE/a3.jpg": (0, 0, 255),
    "Blade B/LE/b1.jpg": (255, 255, 0), "WTG25_ID/id.jpg": (0, 255, 255),
}
N_OBJECTS = len(PHOTOS) * 3 + 1  # original, preview y miniatura por foto + una tira


@pytest.fixture(autouse=True)
def fake_exif(monkeypatch):
    def read(path, exiftool):
        if path.parent.name.endswith("_ID"):
            return {"GPSLatitude": 40.5, "GPSLongitude": -3.5}
        return {}

    monkeypatch.setattr(uploader, "read_exif", read)


def make_wtg(tmp_path, extra=None, photos=None):
    root = tmp_path / "WTG 25"
    root.mkdir(parents=True, exist_ok=True)
    for rel, color in {**(PHOTOS if photos is None else photos), **(extra or {})}.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(color, bytes):
            p.write_bytes(color)
        else:
            Image.new("RGB", (64, 48), color).save(p, "JPEG")
    return root


def make_strip(tmp_path, name="25_A_LeadingEdge.jpg", size=(20, 200)):
    p = tmp_path / "strips" / name
    p.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", size, (9, 9, 9)).save(p, "JPEG")
    return p


def make_plan(root, strips, photo_info=None):
    return UploadPlan(folder=scan_wtg(root), project=Project(PROJECT, "Parque", ORG),
                      asset=Asset(ASSET, "WTG 25", "captured"), blade_length_m=60.0, strips=strips,
                      photo_info=photo_info or {})


class FakeIngest:
    """public.ingest_manifest en miniatura: exige los objetos en Storage y cuenta altas/cambios por id."""

    def __init__(self, tus):
        self.tus, self.ids, self.manifests = tus, set(), []

    def __call__(self, name, params):
        assert name == "ingest_manifest"
        m = params["p_manifest"]
        validate(m)
        self.manifests.append(m)
        errors = [{"path": f"/captures/{i}/paths/{k}", "code": "missing_object"}
                  for i, c in enumerate(m["captures"]) for k, p in c["paths"].items() if p not in self.tus.objects]
        errors += [{"path": f"/mosaics/{i}/path", "code": "missing_object"}
                   for i, x in enumerate(m["mosaics"]) if x["path"] not in self.tus.objects]
        if errors:
            raise APIError({"code": "22023", "message": "manifest_invalid", "details": json.dumps(errors)})
        out = {"inserted": {}, "updated": {}, "skipped": {"findings": []}}
        for kind in ("captures", "mosaics"):
            new = [x["id"] for x in m[kind] if x["id"] not in self.ids]
            out["inserted"][kind] = len(new)
            out["updated"][kind] = len(m[kind]) - len(new)
            self.ids.update(new)
        return out


class FakeDesktop:
    """RPC desktop_* en miniatura: registra las llamadas; el cierre puede fallar."""

    def __init__(self):
        self.calls, self.close_error = [], None

    def __call__(self, name, params):
        self.calls.append((name, params))
        if name == "desktop_open_inspection":
            return {"id": params["p_inspection"] or INSP, "status": "captured", "created": False}
        if name == "desktop_close_inspection" and self.close_error is not None:
            raise self.close_error
        return {"closed_at": "2026-12-13T10:00:00Z"} if name == "desktop_close_inspection" else None

    def named(self, name):
        return [p for n, p in self.calls if n == name]


def route(client, ingest):
    """Las RPC desktop_* van al falso de escritorio; el resto (ingest_manifest) a `ingest`."""
    desktop = getattr(client, "desktop", None) or FakeDesktop()
    client.desktop = desktop
    client.rpc_handler = lambda name, params: (desktop(name, params) if name.startswith("desktop_")
                                               else ingest(name, params))


def ingest_calls(client):
    return [(n, p) for n, p in client.rpc_calls if n == "ingest_manifest"]


def setup(tmp_path, extra=None, strips=None, photo_info=None, photos=None):
    root = make_wtg(tmp_path, extra, photos)
    if strips is None:
        strips = [StripInput("A", "LE", make_strip(tmp_path), None)]
    client = FakeClient({"inspections": [{"id": INSP, "project_id": PROJECT, "asset_id": ASSET,
                                          "kind": "wind_blade", "status": "captured"}]})
    tus = FakeTus()
    route(client, FakeIngest(tus))
    return root, make_plan(root, strips, photo_info), client, tus


def run(plan, client, tus, *, session=None, cancel=None, msgs=None, index=None, exiftool=Path("exiftool")):
    msgs = [] if msgs is None else msgs
    return upload_inspection(plan, session or FakeAppSession(client), index or LocalIndex(plan.folder.path),
                             exiftool, lambda m, f: msgs.append((m, f)), cancel or threading.Event(),
                             tus=tus, supabase_url="http://127.0.0.1:54321", publishable_key="pk")


def manifests(client):
    return [params["p_manifest"] for _, params in ingest_calls(client)]


def test_uploads_each_object_once_and_calls_ingest_per_blade(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    a1 = root / "Blade A/LE/a1.jpg"
    plan.photo_info = {a1: PhotoInfo(5.0, "root_to_tip")}
    msgs = []
    report = run(plan, client, tus, msgs=msgs)

    objects = [c["object"] for c in tus.calls]
    assert len(objects) == N_OBJECTS and len(set(objects)) == N_OBJECTS
    prefix = f"{ORG}/{PROJECT}/{INSP}/"
    assert all(o.startswith(prefix) for o in objects)
    assert {c["type"] for c in tus.calls if c["object"].endswith(".jpg")} == {"image/jpeg"}
    assert {c["type"] for c in tus.calls if c["object"].endswith(".webp")} == {"image/webp"}

    ma, mb = manifests(client)
    assert {c["blade"]["position"] for c in ma["captures"] if "blade" in c} == {"A"}
    id_caps = [c for c in ma["captures"] if "blade" not in c]
    assert len(id_caps) == 1 and ma["inspection"]["id_capture_id"] == id_caps[0]["id"]
    assert len(ma["captures"]) == 4 and [x["blade"] for x in ma["mosaics"]] == ["A"]
    assert "calibration" not in ma["mosaics"][0]
    assert [c["blade"]["position"] for c in mb["captures"]] == ["B"] and mb["mosaics"] == []
    assert "id_capture_id" not in mb["inspection"]
    assert ma["inspection"]["blade_length_m"] == 60.0 and ma["inspection"]["id"] == INSP
    by_name = {c["file_name"]: c for c in ma["captures"]}
    assert by_name["a1.jpg"]["blade"] == {"position": "A", "face": "LE", "radius_center_m": 5.0,
                                          "sequence_direction": "root_to_tip"}
    assert [by_name["a1.jpg"]["sequence_index"], by_name["a2.jpg"]["sequence_index"]] == [0, 1]
    assert (by_name["a1.jpg"]["width_px"], by_name["a1.jpg"]["height_px"]) == (64, 48)

    assert report.inserted == {"captures": 5, "mosaics": 1}
    assert report.updated == {"captures": 0, "mosaics": 0}
    assert report.skipped == {"findings": []} and report.errors == [] and report.cancelled is False
    assert client.desktop.named("desktop_save_position") == [
        {"p_inspection": INSP, "p_lat": 40.5, "p_lon": -3.5, "p_source": "gps"}]
    assert msgs[-1][1] == 1.0
    assert all(0.0 <= f <= 1.0 for _, f in msgs)
    assert [f for _, f in msgs] == sorted(f for _, f in msgs)


def test_second_run_uploads_nothing_and_reports_zero_inserted(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    run(plan, client, tus)
    first = len(tus.calls)

    report = run(plan, client, tus, index=LocalIndex(root))  # índice recargado del disco
    assert len(tus.calls) == first
    assert report.inserted == {"captures": 0, "mosaics": 0}
    assert report.updated == {"captures": 5, "mosaics": 1}
    m1, m2, m3, m4 = manifests(client)
    assert [c["id"] for c in m1["captures"]] == [c["id"] for c in m3["captures"]]
    assert m1["mosaics"][0]["id"] == m3["mosaics"][0]["id"]


def test_skips_corrupt_photo_and_continues(tmp_path):
    root, plan, client, tus = setup(tmp_path, extra={"Blade A/TE/bad.jpg": b"esto no es un jpeg"})
    msgs = []
    report = run(plan, client, tus, msgs=msgs)
    assert any("bad.jpg" in m for m, _ in msgs)
    assert len(tus.calls) == N_OBJECTS
    names = [c["file_name"] for m in manifests(client) for c in m["captures"]]
    assert "bad.jpg" not in names and len(names) == 5
    assert report.errors == [] and report.inserted["captures"] == 5
    assert report.skipped["local_files"] == ["bad.jpg"]


def test_cancel_stops_after_current_file(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    cancel = threading.Event()
    tus.hook = lambda t: cancel.set()  # se cancela durante la primera foto
    report = run(plan, client, tus, cancel=cancel)
    assert len(tus.calls) == 3  # la foto en curso termina (original, preview, miniatura)
    assert ingest_calls(client) == [] and client.desktop.named("desktop_save_position") == []
    assert report.cancelled is True and report.inserted == {} and report.errors == []
    again = LocalIndex(root)
    assert all(again.is_uploaded(c["object"]) for c in tus.calls)


def test_cancel_before_start_uploads_nothing(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    cancel = threading.Event()
    cancel.set()
    report = run(plan, client, tus, cancel=cancel)
    assert tus.calls == [] and ingest_calls(client) == [] and report.cancelled is True


def test_manifest_invalid_returns_path_and_code(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    ingest = FakeIngest(tus)

    def handler(name, params):
        if params["p_manifest"]["mosaics"]:  # la pala A
            raise APIError({"code": "22023", "message": "manifest_invalid", "details": json.dumps(
                [{"path": "/captures/0/paths/original", "code": "missing_object"},
                 {"path": "/inspection/id", "code": "inspection_locked"}])})
        return ingest(name, params)

    route(client, handler)
    msgs = []
    report = run(plan, client, tus, msgs=msgs)
    assert report.errors == [{"path": "/captures/0/paths/original", "code": "missing_object", "blade": "A",
                              "file": "id.jpg"},  # la _ID va primero en el manifiesto de la pala A
                             {"path": "/inspection/id", "code": "inspection_locked", "blade": "A"}]
    assert report.inserted == {"captures": 1, "mosaics": 0}  # la pala B sí entró
    assert any("A" in m and "rechaz" in m for m, _ in msgs)


@pytest.mark.parametrize("exc", [
    APIError({"code": "22023", "message": "manifest_invalid", "details": "no es json"}),
    APIError({"code": "22023", "message": "manifest_invalid", "details": json.dumps([{"path": 3}])}),
    APIError({"code": "P0001", "message": "otra_cosa", "details": None}),
    RuntimeError("sin red"),
])
def test_unknown_ingest_error_becomes_unknown_code(tmp_path, exc):
    root, plan, client, tus = setup(tmp_path)

    def handler(name, params):
        raise exc

    route(client, handler)
    report = run(plan, client, tus)
    assert report.errors == [{"path": "", "code": "unknown", "blade": "A"},
                             {"path": "", "code": "unknown", "blade": "B"}]


@pytest.mark.parametrize("code, message, expected", [
    ("42501", "not_allowed", UploadNotAllowed),
    ("P0001", "inspection_closed", InspectionClosed),
    ("P0001", "inspection_locked", InspectionLocked),
    ("P0001", "inspection_deleting", InspectionDeleting),
])
def test_ingest_state_rejection_is_raised_classified(tmp_path, code, message, expected):
    """Sin permiso, cerrada, aprobada o en eliminación al registrar una pala: no es un error del
    manifiesto («actualiza la app»), se lanza clasificado como al abrir o cerrar."""
    root, plan, client, tus = setup(tmp_path)

    def handler(name, params):
        raise APIError({"code": code, "message": message, "details": None})

    route(client, handler)
    with pytest.raises(expected):
        run(plan, client, tus)
    assert len(ingest_calls(client)) == 1  # no se siguen registrando palas
    assert client.desktop.named("desktop_close_inspection") == []


def test_manifest_invalid_details_already_parsed(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    err = [{"path": "/captures/1/sha256", "code": "duplicate_sha256"}]

    def handler(name, params):
        raise APIError({"code": "22023", "message": "manifest_invalid", "details": err})

    route(client, handler)
    # pala A: la captura 1 existe (lleva "file"); pala B: solo tiene una captura (sin "file")
    assert run(plan, client, tus).errors == [err[0] | {"blade": "A", "file": "a1.jpg"}, err[0] | {"blade": "B"}]


def test_refreshes_token_before_each_upload(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    session = FakeAppSession(client)
    run(plan, client, tus, session=session)
    assert len(tus.calls) == N_OBJECTS
    assert session.calls == N_OBJECTS + 2 + 1 + 1  # cada subida, cada manifiesto, la posición y el cierre
    tokens = [int(c["token"][3:]) for c in tus.calls]
    assert tokens == sorted(set(tokens))  # un token pedido justo antes de cada subida


def test_session_lost_propagates_after_saving_index(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    with pytest.raises(SessionLost):
        run(plan, client, tus, session=FakeAppSession(client, lose_after=4))
    assert len(tus.calls) == 4 and ingest_calls(client) == []
    again = LocalIndex(root)
    assert all(again.is_uploaded(c["object"]) for c in tus.calls)
    sha = sha256_file(Path(tus.calls[0]["path"]))
    assert again.capture_id(sha) in tus.calls[0]["object"]


def test_identical_sha_uploaded_once(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    (root / "Blade B/TE").mkdir(parents=True)
    shutil.copyfile(root / "Blade A/LE/a1.jpg", root / "Blade B/TE/dup.jpg")
    plan = make_plan(root, plan.strips)
    msgs = []
    report = run(plan, client, tus, msgs=msgs)
    assert len(tus.calls) == N_OBJECTS
    names = [c["file_name"] for m in manifests(client) for c in m["captures"]]
    assert "dup.jpg" not in names and report.inserted["captures"] == 5
    assert any("dup.jpg" in m and "idéntica" in m for m, _ in msgs)


def test_load_warning_is_reported_through_progress(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    (root / INDEX_NAME).write_text("{roto", encoding="utf-8")
    index = LocalIndex(root)
    msgs = []
    run(plan, client, tus, msgs=msgs, index=index)
    assert msgs[0][0] == index.load_warning


def test_strip_calibration_scaled_to_uploaded_size(tmp_path):
    strip = make_strip(tmp_path, size=(10, 12000))
    cal = {"tip_row_px": 600, "root_row_px": 11400, "blade_length_m": 60.0, "mm_per_px": 2.0, "root_at_top": False}
    root, plan, client, tus = setup(tmp_path, strips=[StripInput("A", "LE", strip, cal)])
    run(plan, client, tus)
    mos = manifests(client)[0]["mosaics"][0]
    assert mos["height_px"] == 8000
    assert mos["calibration"] == {"tip_row_px": 400, "root_row_px": 7600, "blade_length_m": 60.0,
                                  "mm_per_px": 3.0, "root_at_top": False}


def test_strip_of_blade_without_photos_is_not_uploaded(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    plan.strips.append(StripInput("C", "LE", make_strip(tmp_path, "25_C_LeadingEdge.jpg"), None))
    msgs = []
    report = run(plan, client, tus, msgs=msgs)
    assert len(tus.calls) == N_OBJECTS and len(ingest_calls(client)) == 2
    assert any("C" in m and "sin fotos" in m for m, _ in msgs)
    assert report.errors == []


# --- ronda de correcciones 1 ---------------------------------------------------------------------

def test_missing_exiftool_propagates_and_saves_index(tmp_path, monkeypatch):
    from nexus_desktop.domain import exif

    monkeypatch.setattr(uploader, "read_exif", exif.read_exif)  # el real: lanza el ejecutable
    root, plan, client, tus = setup(tmp_path)
    msgs = []
    with pytest.raises(FileNotFoundError):
        run(plan, client, tus, msgs=msgs, exiftool=tmp_path / "no-existe" / "exiftool.exe")
    assert tus.calls == [] and ingest_calls(client) == []
    data = json.loads((root / INDEX_NAME).read_text(encoding="utf-8"))
    assert data["inspections"] == {ASSET: INSP} and len(data["captures"]) == 1  # id creado y guardado
    assert not any("omitida" in m for m, _ in msgs)


@pytest.mark.parametrize("exc", [
    __import__("subprocess").CalledProcessError(1, "exiftool"),
    json.JSONDecodeError("x", "", 0),
])
def test_exiftool_failure_on_one_file_skips_only_that_file(tmp_path, monkeypatch, exc):
    def read(path, exiftool):
        if path.name == "a2.jpg":
            raise exc
        return {}

    monkeypatch.setattr(uploader, "read_exif", read)
    root, plan, client, tus = setup(tmp_path)
    report = run(plan, client, tus)
    assert report.skipped["local_files"] == ["a2.jpg"]
    assert len(tus.calls) == N_OBJECTS - 3 and report.errors == []


def test_programming_error_is_not_hidden_as_corrupt_photo(tmp_path, monkeypatch):
    def read(path, exiftool):
        raise TypeError("fallo de programación")

    monkeypatch.setattr(uploader, "read_exif", read)
    root, plan, client, tus = setup(tmp_path)
    with pytest.raises(TypeError):
        run(plan, client, tus)


def test_all_photos_corrupt_reports_no_valid_photos(tmp_path):
    photos = {rel: f"basura {rel}".encode() for rel in PHOTOS}
    root, plan, client, tus = setup(tmp_path, photos=photos)
    msgs = []
    report = run(plan, client, tus, msgs=msgs)
    assert report.errors == [{"path": "", "code": "no_valid_photos"}]
    assert sorted(report.skipped["local_files"]) == sorted(Path(r).name for r in PHOTOS)  # la _ID una sola vez
    assert tus.calls == [] and ingest_calls(client) == [] and client.desktop.named("desktop_save_position") == []
    assert not any("láser" in m for m, _ in msgs)
    assert msgs[-1][0] == "Subida terminada con errores."


def test_id_only_turbine_sends_id_manifest_and_position(tmp_path):
    root, plan, client, tus = setup(tmp_path, photos={"WTG25_ID/id.jpg": (0, 255, 255)}, strips=[])
    report = run(plan, client, tus)
    assert len(tus.calls) == 3
    (m,) = manifests(client)
    assert len(m["captures"]) == 1 and "blade" not in m["captures"][0] and m["mosaics"] == []
    assert m["inspection"]["id_capture_id"] == m["captures"][0]["id"]
    assert report.inserted == {"captures": 1, "mosaics": 0} and report.errors == []
    assert client.desktop.named("desktop_save_position") == [
        {"p_inspection": INSP, "p_lat": 40.5, "p_lon": -3.5, "p_source": "gps"}]


def test_nothing_to_upload(tmp_path):
    root, plan, client, tus = setup(tmp_path, photos={}, strips=[])
    msgs = []
    report = run(plan, client, tus, msgs=msgs)
    assert report.errors == [{"path": "", "code": "nothing_to_upload"}]
    assert tus.calls == [] and ingest_calls(client) == [] and client.desktop.named("desktop_save_position") == []
    assert any("No hay fotos" in m for m, _ in msgs) and not any("láser" in m for m, _ in msgs)


def test_session_lost_before_ingest_propagates(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    blade_a_objects = 4 * 3 + 1  # _ID + 3 fotos de A, y la tira de A
    with pytest.raises(SessionLost):
        run(plan, client, tus, session=FakeAppSession(client, lose_after=blade_a_objects))
    assert len(tus.calls) == blade_a_objects and ingest_calls(client) == []
    again = LocalIndex(root)
    assert all(again.is_uploaded(c["object"]) for c in tus.calls)


def test_accented_folder_path(tmp_path):
    base = tmp_path / "Año 2026"
    root, plan, client, tus = setup(base)
    report = run(plan, client, tus)
    assert len(tus.calls) == N_OBJECTS and len(ingest_calls(client)) == 2 and report.errors == []
    assert root == base / "WTG 25" and (root / INDEX_NAME).exists()
    again = LocalIndex(root)
    assert again.load_warning is None and all(again.is_uploaded(c["object"]) for c in tus.calls)


def test_index_is_on_disk_when_first_upload_happens(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    seen = []

    def hook(t):
        if len(t.calls) == 1:
            data = json.loads((root / INDEX_NAME).read_text(encoding="utf-8"))
            cap_id = t.calls[0]["object"].split("/captures/")[1].split("/")[0]
            seen.append((cap_id in data["captures"].values(), data["inspections"].get(ASSET)))

    tus.hook = hook
    run(plan, client, tus)
    assert seen == [(True, INSP)]


def test_missing_object_is_unmarked_and_retry_resends_it(tmp_path):
    """El servidor dice missing_object (el objeto se borró de Storage pero el índice lo da por subido):
    se quita del índice, y el reintento vuelve a subir exactamente ese archivo y registra la pala."""
    root, plan, client, tus = setup(tmp_path)
    run(plan, client, tus)
    ma = manifests(client)[0]
    a2 = next(c for c in ma["captures"] if c.get("file_name") == "a2.jpg")
    lost_photo = a2["paths"]["original"]
    lost_strip = ma["mosaics"][0]["path"]
    tus.objects -= {lost_photo, lost_strip}  # borrados en Storage por un administrador
    first = len(tus.calls)

    report = run(plan, client, tus, index=LocalIndex(root))
    assert len(tus.calls) == first  # el índice los daba por subidos
    codes = {(e["code"], e.get("file")) for e in report.errors}
    assert codes == {("missing_object", "a2.jpg"), ("missing_object", "25_A_LeadingEdge.jpg")}
    assert all(e["blade"] == "A" for e in report.errors)
    index = LocalIndex(root)  # ya guardado en disco
    assert not index.is_uploaded(lost_photo) and not index.is_uploaded(lost_strip)

    report = run(plan, client, tus, index=index)
    assert sorted(c["object"] for c in tus.calls[first:]) == sorted([lost_photo, lost_strip])
    assert report.errors == []


def test_error_file_names_resolved_from_manifest(tmp_path):
    root, plan, client, tus = setup(tmp_path)

    def handler(name, params):
        m = params["p_manifest"]
        if m["mosaics"]:
            raise APIError({"code": "22023", "message": "manifest_invalid", "details": json.dumps(
                [{"path": "/captures/1/sha256", "code": "duplicate_sha256"},
                 {"path": "/mosaics/0/id", "code": "duplicate_id"},
                 {"path": "/inspection/id", "code": "inspection_locked"},
                 {"path": "/captures/99/id", "code": "duplicate_id"}])})
        return FakeIngest(tus)(name, params)

    route(client, handler)
    report = run(plan, client, tus)
    ma = manifests(client)[0]
    errs = report.errors
    assert errs[0] == {"path": "/captures/1/sha256", "code": "duplicate_sha256", "blade": "A",
                       "file": ma["captures"][1]["file_name"]}
    assert errs[1]["file"] == "25_A_LeadingEdge.jpg"
    assert "file" not in errs[2] and "file" not in errs[3]  # sin archivo o fuera de rango


@pytest.mark.parametrize("case", ["save_fails", "no_position", "no_id"])
def test_position_not_saved_is_reported_as_warning(tmp_path, monkeypatch, case):
    photos = {k: v for k, v in PHOTOS.items() if case != "no_id" or "_ID" not in k}
    root, plan, client, tus = setup(tmp_path, photos=photos)
    if case == "no_position":
        monkeypatch.setattr(uploader, "read_exif", lambda path, exiftool: {})
    if case == "save_fails":
        ingest, desktop = FakeIngest(tus), client.desktop

        def handler(name, params):
            if name == "desktop_save_position":
                raise RuntimeError("red")
            return desktop(name, params)
        client.rpc_handler = lambda name, params: (handler(name, params) if name.startswith("desktop_")
                                                   else ingest(name, params))
    report = run(plan, client, tus)
    assert report.errors == []
    assert len(report.warnings) == 1 and "posición" in report.warnings[0]
    # solo el fallo al guardar se arregla reintentando; la falta de _ID o de posición, no
    retryable = case == "save_fails"
    assert report.retryable_warnings == (report.warnings if retryable else [])


def test_position_saved_has_no_warning(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    assert run(plan, client, tus).warnings == []


# --- revisión final: tira cambiada -------------------------------------------------------------

def test_changed_strip_is_resent_and_unchanged_is_not(tmp_path):
    """Reprocesar (invertir un tramo, quitar una foto borrosa…) reescribe la tira con el MISMO nombre:
    el reintento debe volver a subir exactamente esa tira; una tira sin cambios no se reenvía."""
    strip_a = make_strip(tmp_path)
    strip_b = make_strip(tmp_path, "25_B_LeadingEdge.jpg")
    root, plan, client, tus = setup(tmp_path, strips=[StripInput("A", "LE", strip_a, None),
                                                      StripInput("B", "LE", strip_b, None)])
    run(plan, client, tus)
    first = len(tus.calls)
    path_a = manifests(client)[0]["mosaics"][0]["path"]

    Image.new("RGB", (20, 300), (200, 10, 10)).save(strip_a, "JPEG")  # tira A reprocesada
    report = run(plan, client, tus, index=LocalIndex(root))
    new_a = manifests(client)[-2]["mosaics"][0]["path"]
    assert new_a != path_a  # tira versionada: contenido distinto, ruta distinta
    assert [c["object"] for c in tus.calls[first:]] == [new_a]
    assert manifests(client)[-2]["mosaics"][0]["height_px"] == 300 and report.errors == []

    again = len(tus.calls)
    run(plan, client, tus, index=LocalIndex(root))  # sin cambios: nada se reenvía
    assert len(tus.calls) == again


def test_strip_marked_uploaded_by_old_index_is_resent_once(tmp_path):
    """Índice de una versión anterior (sin huella de la tira): se reenvía una vez y después no."""
    root, plan, client, tus = setup(tmp_path)
    run(plan, client, tus)
    path = manifests(client)[0]["mosaics"][0]["path"]
    data = json.loads((root / INDEX_NAME).read_text(encoding="utf-8"))
    data.pop("uploaded_sha256", None)
    (root / INDEX_NAME).write_text(json.dumps(data), encoding="utf-8")
    first = len(tus.calls)

    run(plan, client, tus, index=LocalIndex(root))
    assert [c["object"] for c in tus.calls[first:]] == [path]
    run(plan, client, tus, index=LocalIndex(root))
    assert len(tus.calls) == first + 1


# --- revisión final: los temporales nunca salen de datos del índice ---------------------------

def test_scratch_paths_never_derived_from_index_ids(tmp_path, monkeypatch):
    """Un id del índice (aunque llegue en memoria sin validar) nunca se usa como ruta local: un id
    con forma de carpeta no debe acabar borrada por la limpieza de temporales."""
    victim = tmp_path / "victima"
    victim.mkdir()
    (victim / "importante.txt").write_text("no borrar", encoding="utf-8")
    root, plan, client, tus = setup(tmp_path)
    index = LocalIndex(root)
    for i, rel in enumerate(PHOTOS):
        index._data["captures"][sha256_file(root / rel)] = str(victim if i == 0 else victim / f"s{i}")
    index._data["mosaics"]["25_A_LeadingEdge.jpg"] = str(victim / "x")

    seen = []
    real_deriv, real_strip = uploader.make_derivatives, uploader.mosaics.make_strip
    monkeypatch.setattr(uploader, "make_derivatives", lambda src, out: seen.append(out) or real_deriv(src, out))
    monkeypatch.setattr(uploader.mosaics, "make_strip", lambda src, out: seen.append(out) or real_strip(src, out))
    run(plan, client, tus, index=index)
    assert (victim / "importante.txt").read_text(encoding="utf-8") == "no borrar"
    assert len(seen) == len(PHOTOS) + 1
    assert all(str(victim) not in str(p) and p.parent.name.startswith("nexus_upload_") for p in seen)


def test_exiftool_timeout_on_one_file_skips_it_with_spanish_message(tmp_path, monkeypatch):
    import subprocess

    def read(path, exiftool):
        if path.name == "a2.jpg":
            raise subprocess.TimeoutExpired("exiftool", 60)
        return {}

    monkeypatch.setattr(uploader, "read_exif", read)
    root, plan, client, tus = setup(tmp_path)
    msgs = []
    report = run(plan, client, tus, msgs=msgs)
    assert report.skipped["local_files"] == ["a2.jpg"] and report.errors == []
    assert len(tus.calls) == N_OBJECTS - 3
    assert any("a2.jpg" in m and "exiftool no respondió" in m for m, _ in msgs)


def test_calibration_without_mm_per_px_is_not_attached(tmp_path):
    cal = {"tip_row_px": None, "root_row_px": None, "blade_length_m": 60.0, "mm_per_px": None, "root_at_top": None}
    strip = make_strip(tmp_path)
    root, plan, client, tus = setup(tmp_path, strips=[StripInput("A", "LE", strip, cal)])
    run(plan, client, tus)
    assert "calibration" not in manifests(client)[0]["mosaics"][0]


@pytest.mark.filterwarnings("ignore::PIL.Image.DecompressionBombWarning")
def test_photo_bomb_is_skipped_but_big_strip_is_uploaded(tmp_path, monkeypatch):
    """La protección de Pillow sigue activa para las fotos (una «bomba» se omite como dañada); las
    tiras, panorámicas largas, se abren con el límite relajado solo mientras se leen."""
    import io

    buf = io.BytesIO()
    Image.new("RGB", (100, 100), (5, 5, 5)).save(buf, "JPEG")
    strip = make_strip(tmp_path, size=(60, 400))
    root, plan, client, tus = setup(tmp_path, extra={"Blade A/TE/bomba.jpg": buf.getvalue()},
                                    strips=[StripInput("A", "LE", strip, None)])
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 1600)  # error > 3200 px: fotos 64x48 sí, 100x100 no
    report = run(plan, client, tus)
    assert report.skipped["local_files"] == ["bomba.jpg"] and report.errors == []
    assert len(tus.calls) == N_OBJECTS  # todas las demás fotos y la tira de 60x400
    assert Image.MAX_IMAGE_PIXELS == 1600


def test_estimated_gsd_goes_to_the_manifest_only_for_photos_without_laser(tmp_path, monkeypatch):
    laser = {"LRFTargetDistance": 4.5, "LRFStatus": "Normal", "CalibratedFocalLength": 3725.0}

    def read(path, exiftool):
        if path.parent.name.endswith("_ID"):
            return {"GPSLatitude": 40.5, "GPSLongitude": -3.5}
        return dict(laser) if path.name == "a2.jpg" else {}

    monkeypatch.setattr(uploader, "read_exif", read)
    root, plan, client, tus = setup(tmp_path)
    plan.photo_info = {root / "Blade A/LE/a1.jpg": PhotoInfo(1.0, "root_to_tip", 1.7),
                       root / "Blade A/LE/a2.jpg": PhotoInfo(2.0, "root_to_tip", 9.9)}  # a2 tiene láser
    run(plan, client, tus)  # FakeIngest valida cada manifiesto contra el esquema
    caps = {c["file_name"]: c for m in manifests(client) for c in m["captures"]}
    assert caps["a1.jpg"]["gsd"] == {"mm_px": 1.7, "source": "mosaic_calibration", "confidence": "low"}
    assert caps["a2.jpg"]["gsd"] == {"mm_px": pytest.approx(4500 / 3725.0), "source": "lrf", "confidence": "high"}
    assert caps["a3.jpg"]["gsd"] is None


# --- Errores de Storage/TUS ------------------------------------------------------------------

def _tus_fails_with(monkeypatch, error):
    from nexus_desktop.nexus import upload

    class FakeUploader:
        def upload(self):
            raise error

    class FakeTusClient:
        def __init__(self, *a, **k):
            pass

        def uploader(self, *a, **k):
            return FakeUploader()

    monkeypatch.setattr(upload.client, "TusClient", FakeTusClient)
    return upload


def _call(upload, tmp_path):
    f = tmp_path / "a.jpg"
    f.write_bytes(b"x")
    upload.tus_upload(f, "o/a.jpg", "image/jpeg", supabase_url="http://127.0.0.1:54321",
                      access_token="tok", publishable_key="pk")


@pytest.mark.parametrize("body", [
    '{"statusCode":"403","error":"Unauthorized","message":"new row violates row-level security policy"}',
    "Row-Level Security policy violation"])
def test_tus_403_rls_becomes_storage_forbidden(tmp_path, monkeypatch, body):
    from tusclient.exceptions import TusCommunicationError
    upload = _tus_fails_with(monkeypatch, TusCommunicationError("fallo", status_code=403, response_content=body))
    with pytest.raises(upload.StorageForbidden) as info:
        _call(upload, tmp_path)
    assert "tok" not in str(info.value) and "No tienes permiso" in str(info.value)


@pytest.mark.parametrize("error", [
    pytest.param("TusCommunicationError 500", id="500"),
    pytest.param("TusCommunicationError 403 sin RLS", id="403-otro"),
    pytest.param("ConnectionError", id="red")])
def test_tus_other_failures_stay_generic_and_retryable(tmp_path, monkeypatch, error):
    import requests
    from tusclient.exceptions import TusCommunicationError
    exc = {"TusCommunicationError 500": TusCommunicationError("x", status_code=500, response_content="boom"),
           "TusCommunicationError 403 sin RLS": TusCommunicationError("x", status_code=403, response_content="expired"),
           "ConnectionError": requests.ConnectionError("sin red")}[error]
    upload = _tus_fails_with(monkeypatch, exc)
    with pytest.raises(type(exc)):
        _call(upload, tmp_path)


def _storage_403(tus):
    from nexus_desktop.nexus.upload import StorageForbidden

    def boom(t):
        raise StorageForbidden("No tienes permiso para subir a esta inspección")

    tus.hook = boom


def test_storage_forbidden_reprobes_and_open_inspection_is_a_machine_error(tmp_path):
    """403 de Storage con la inspección abierta y permitida: se pregunta a NEXUS (se abre otra vez) y,
    como sigue abierta, es un error de esta máquina que se reintenta (no «blocked»)."""
    root, plan, client, tus = setup(tmp_path)
    _storage_403(tus)
    with pytest.raises(ServerRejected) as info:
        run(plan, client, tus)
    assert str(info.value) == STORAGE_REJECTED_TEXT
    assert len(tus.calls) == 1 and ingest_calls(client) == []
    assert len(client.desktop.named("desktop_open_inspection")) == 2  # abrir y la consulta tras el 403


@pytest.mark.parametrize("probe, expected", [
    (APIError({"code": "P0001", "message": "inspection_closed", "details": None}), InspectionClosed),
    (APIError({"code": "42501", "message": "not_allowed", "details": None}), UploadNotAllowed),
    (APIError({"code": "P0001", "message": "inspection_deleting", "details": None}), InspectionDeleting),
    (APIError({"code": "P0001", "message": "inspection_locked", "details": None}), InspectionLocked),
    (ConnectionError("sin red"), InspectionError),
])
def test_storage_forbidden_raises_the_real_cause(tmp_path, probe, expected):
    root, plan, client, tus = setup(tmp_path)
    _storage_403(tus)
    desktop = client.desktop
    opens = []

    def handler(name, params):
        if name == "desktop_open_inspection":
            opens.append(params)
            if len(opens) == 2:
                raise probe
        return desktop(name, params) if name.startswith("desktop_") else FakeIngest(tus)(name, params)

    client.rpc_handler = handler
    with pytest.raises(expected) as info:
        run(plan, client, tus)
    assert len(opens) == 2
    if expected is InspectionError:  # sin red: transitorio, no un rechazo de NEXUS
        assert not isinstance(info.value, ServerRejected)


# --- tiras versionadas y caché de 6 meses ------------------------------------------------------

def test_strip_path_is_versioned_by_source_hash_under_mosaic_prefix(tmp_path):
    import re

    from nexus_desktop.domain.media import sha256_file  # misma huella que usa el uploader
    root, plan, client, tus = setup(tmp_path)
    run(plan, client, tus)
    m = manifests(client)[0]["mosaics"][0]
    sha = sha256_file(plan.strips[0].path)
    assert m["path"] == f"{ORG}/{PROJECT}/{INSP}/mosaics/{m['id']}/strip-{sha[:8]}.webp"
    assert re.fullmatch(r".+/mosaics/[0-9a-f-]{36}/strip-[0-9a-f]{8}\.webp", m["path"])
    assert m["path"] in tus.objects  # FakeIngest ya validó el esquema del manifiesto


def test_same_strip_content_same_path_across_runs(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    run(plan, client, tus)
    run(plan, client, tus, index=LocalIndex(root))
    ms = [m["mosaics"][0]["path"] for m in manifests(client) if m["mosaics"]]
    assert len(ms) == 2 and ms[0] == ms[1]


def test_reprocessed_strip_uploads_new_object_and_keeps_old_one(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    run(plan, client, tus)
    old = manifests(client)[0]["mosaics"][0]
    Image.new("RGB", (20, 300), (200, 10, 10)).save(plan.strips[0].path, "JPEG")
    first = len(tus.calls)
    run(plan, client, tus, index=LocalIndex(root))
    new = [m for m in manifests(client)[1:] if m["mosaics"]][0]["mosaics"][0]
    assert new["id"] == old["id"] and new["path"] != old["path"]
    assert [c["object"] for c in tus.calls[first:]] == [new["path"]]
    assert {old["path"], new["path"]} <= tus.objects  # el viejo queda huérfano: la app no borra nada


def test_missing_object_works_with_versioned_strip_path(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    run(plan, client, tus)
    path = manifests(client)[0]["mosaics"][0]["path"]
    assert "strip-" in path
    tus.objects.discard(path)
    run(plan, client, tus, index=LocalIndex(root))
    assert not LocalIndex(root).is_uploaded(path)


def test_cache_control_is_six_months_for_photos_and_strips(tmp_path, monkeypatch):
    from nexus_desktop.nexus import upload

    assert upload.CACHE_CONTROL == "15552000" and int(upload.CACHE_CONTROL) == 180 * 24 * 3600
    seen = []

    class RecUploader:
        def __init__(self, metadata):
            self.metadata = metadata

        def upload(self):
            seen.append(self.metadata)

    class RecClient:
        def __init__(self, *a, **k):
            pass

        def uploader(self, path, chunk_size=None, metadata=None):
            return RecUploader(metadata)

    monkeypatch.setattr(upload.client, "TusClient", RecClient)
    root, plan, client, _ = setup(tmp_path)
    route(client, lambda name, params: {"inserted": {}, "updated": {}, "skipped": {"findings": []}})
    run(plan, client, upload.tus_upload)
    names = [m["objectName"] for m in seen]
    assert any("/original" in n or n.endswith(".jpg") for n in names) and any("strip-" in n for n in names)
    assert any(n.endswith("preview.webp") or "preview" in n for n in names)
    assert any("thumb" in n for n in names)
    assert seen and all(m["cacheControl"] == "15552000" for m in seen)


def closes(client):
    return client.desktop.named("desktop_close_inspection")


def test_upload_closes_inspection_when_complete(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    report = run(plan, client, tus)
    assert report.errors == [] and closes(client) == [{"p_inspection": INSP}]
    names = [n for n, _ in client.rpc_calls]
    assert names.index("desktop_close_inspection") > max(i for i, n in enumerate(names) if n == "ingest_manifest")
    assert names[-1] == "desktop_close_inspection"


def test_upload_does_not_close_with_errors(tmp_path):
    root, plan, client, tus = setup(tmp_path)

    def handler(name, params):
        raise APIError({"code": "22023", "message": "manifest_invalid",
                        "details": json.dumps([{"path": "/inspection/id", "code": "inspection_locked"}])})
    route(client, handler)
    assert run(plan, client, tus).errors and closes(client) == []


def test_upload_does_not_close_when_cancelled_or_retryable(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    cancel = threading.Event()
    cancel.set()
    assert run(plan, client, tus, cancel=cancel).cancelled and closes(client) == []
    root, plan, client, tus = setup(tmp_path / "r")
    ingest, desktop = FakeIngest(tus), client.desktop

    def handler(name, params):
        if name == "desktop_save_position":
            raise RuntimeError("red")
        return desktop(name, params)
    client.rpc_handler = lambda name, params: handler(name, params) if name.startswith("desktop_") else ingest(name, params)
    report = run(plan, client, tus)
    assert report.retryable_warnings and closes(client) == []


def test_upload_reports_incomplete_on_close(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    client.desktop.close_error = APIError({"code": "P0001", "message": "inspection_incomplete",
                                           "details": json.dumps(["B-PS", "B-SS"])})
    report = run(plan, client, tus)
    assert report.errors == [{"path": "/inspection", "code": "inspection_incomplete", "missing": ["B-PS", "B-SS"]}]


@pytest.mark.parametrize("code,message,exc", [("P0001", "inspection_closed", "InspectionClosed"),
                                              ("42501", "not_allowed", "UploadNotAllowed")])
def test_close_closed_or_not_allowed_propagates(tmp_path, code, message, exc):
    from nexus_desktop.nexus import projects
    root, plan, client, tus = setup(tmp_path)
    client.desktop.close_error = APIError({"code": code, "message": message, "details": None})
    with pytest.raises(getattr(projects, exc)):
        run(plan, client, tus)


def with_desktop_error(client, tus, name, error):
    ingest, desktop = FakeIngest(tus), client.desktop

    def handler(n, params):
        if n == name:
            raise error
        return desktop(n, params)
    client.rpc_handler = lambda n, params: handler(n, params) if n.startswith("desktop_") else ingest(n, params)


def test_close_network_failure_becomes_retryable_warning(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    with_desktop_error(client, tus, "desktop_close_inspection", RuntimeError("sin red"))
    report = run(plan, client, tus)
    assert report.errors == [] and len(report.retryable_warnings) == 1
    assert "cerrar" in report.retryable_warnings[0]


def test_close_session_lost_propagates(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    with_desktop_error(client, tus, "desktop_close_inspection", SessionLost("x"))
    with pytest.raises(SessionLost):
        run(plan, client, tus)


def test_save_position_deleting_is_terminal(tmp_path):
    from nexus_desktop.nexus.projects import InspectionDeleting
    root, plan, client, tus = setup(tmp_path)
    with_desktop_error(client, tus, "desktop_save_position",
                       APIError({"code": "P0001", "message": "inspection_deleting", "details": None}))
    with pytest.raises(InspectionDeleting):
        run(plan, client, tus)


def test_save_position_invalid_position_is_permanent_warning_and_still_closes(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    with_desktop_error(client, tus, "desktop_save_position",
                       APIError({"code": "22023", "message": "invalid_position", "details": None}))
    report = run(plan, client, tus)
    assert report.errors == [] and report.retryable_warnings == []
    assert any("posición" in w for w in report.warnings)
    assert closes(client) == [{"p_inspection": INSP}]


def test_upload_does_not_close_with_local_files_skipped(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    (root / "Blade A/LE/a1.jpg").write_bytes(b"no es una imagen")
    report = run(plan, client, tus)
    assert report.skipped.get("local_files") and closes(client) == []


def test_single_stop_manifest_has_method_and_axis_and_validates(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    plan.method = "single_stop"
    axis = {"axis_image_deg": -7.5, "axis_view_deg": 88.0, "focal_px": 3725.0,
            "radius_confidence": "high", "axis_confidence": "low"}
    plan.photo_info = {root / "Blade A/LE/a1.jpg": PhotoInfo(1.0, "root_to_tip", None, axis)}
    run(plan, client, tus)  # FakeIngest valida cada manifiesto contra el esquema
    ms = manifests(client)
    assert all(m["inspection"]["method"] == "single_stop" for m in ms)
    caps = {c["file_name"]: c for m in ms for c in m["captures"]}
    assert {k: caps["a1.jpg"]["blade"][k] for k in axis} == axis
    assert "axis_image_deg" not in caps["a2.jpg"]["blade"]


def test_standard_manifest_has_method_standard_and_no_axis_keys(tmp_path):
    root, plan, client, tus = setup(tmp_path)
    plan.method = "standard"
    plan.photo_info = {root / "Blade A/LE/a1.jpg": PhotoInfo(1.0, "root_to_tip")}
    run(plan, client, tus)
    for m in manifests(client):
        assert m["inspection"]["method"] == "standard"
        for c in m["captures"]:
            assert not {"axis_image_deg", "axis_view_deg", "focal_px", "radius_confidence",
                        "axis_confidence"} & set(c.get("blade", {}))


def test_scaled_calibration_keeps_rows_outside_the_strip_unclamped():
    cal = {"tip_row_px": 9000, "root_row_px": -120, "blade_length_m": 60.0,
           "mm_per_px": 60000 / 9120, "root_at_top": True}
    out = uploader._scaled_calibration(cal, 16000, 8000)
    assert (out["root_row_px"], out["tip_row_px"]) == (-60, 4500)
    length_mm = abs(out["tip_row_px"] - out["root_row_px"]) * out["mm_per_px"]
    assert length_mm == pytest.approx(60000, rel=0.005)


# --- revisión final: del estado a la subida, encadenados (I1) ----------------------------------

@pytest.mark.parametrize("method", ["standard", "single_stop"])
def test_plan_from_state_to_upload_validates_and_carries_confidences_only_in_single_stop(tmp_path, method):
    from nexus_desktop.domain.reconstruction import PhotoResult, SectionResult
    from nexus_desktop.ui.app import AppState
    from nexus_desktop.ui.screens.upload import build_upload_plan

    root, _plan, client, tus = setup(tmp_path)
    state = AppState()
    state.wtg = scan_wtg(root)
    state.project, state.asset = Project(PROJECT, "Parque", ORG), Asset(ASSET, "WTG 25", "captured")
    state.blade_length_m = 60.0
    state.method = method
    state.sections = []
    for blade, faces in state.wtg.blades.items():     # como un archivo 0.3.0: sin eje ni confianzas
        for face, photos in faces.items():
            strip = make_strip(tmp_path, f"25_{blade}_{face}.jpg")
            state.sections.append(SectionResult(
                blade=blade, face=face, strip_path=strip, width_px=20, height_px=200,
                calibration={"tip_row_px": 10, "root_row_px": 190, "blade_length_m": 60.0,
                             "mm_per_px": 60000 / 180, "root_at_top": False},
                photos=[PhotoResult(p, radius_m=10.0 + 5 * i, gsd_mm_px=1.0) for i, p in enumerate(photos)],
                direction="root_to_tip"))
    report = run(build_upload_plan(state), client, tus)   # FakeIngest valida cada manifiesto
    assert report.errors == []
    ms = manifests(client)
    assert ms and all(m["inspection"]["method"] == method for m in ms)
    blades = [c["blade"] for m in ms for c in m["captures"] if c.get("blade")]
    assert len(blades) == 4                               # las cuatro fotos de pala
    for b in blades:
        if method == "single_stop":
            assert b["radius_confidence"] == "low" and b["axis_confidence"] == "low"
        else:
            assert not {"radius_confidence", "axis_confidence"} & set(b)
        assert not {"axis_image_deg", "axis_view_deg", "focal_px"} & set(b)
