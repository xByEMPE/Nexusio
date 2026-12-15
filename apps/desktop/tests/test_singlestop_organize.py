"""Carpeta ordenada, foto de ID y archivo de la inspección de Single Stop."""
import os
import threading
from datetime import timedelta

import pytest

from nexus_desktop.domain.wtg_folder import scan_wtg
from nexus_desktop.singlestop.excel_source import SourceError
from nexus_desktop.singlestop.nexus_source import is_result_json, read_flights
from nexus_desktop.singlestop.organize import (
    DISCARDED_DIR, SIDECAR, find_card_id_photo, has_id_photo, load_inspection, organize_nexus, save_sidecar,
    set_id_photo)
from test_singlestop_nexus_source import T0, flight_json, write

EXIFTOOL = None


def _exif(late=None, skip=()):
    """Lector EXIF falso: la hora de cada foto = hora de captura de su número (+ retraso)."""
    late = late or {}

    def reader(paths, exiftool, cancel=None):
        out = {}
        for p in paths:
            n = int(p.stem.split("_")[2])
            if n in skip:
                out[p] = None
                continue
            t = T0 + timedelta(seconds=n + late.get(n, 0))
            out[p] = {"UTCAtExposure": t.strftime("%Y:%m:%d %H:%M:%SZ")}
        return out
    return reader


def _card(tmp_path, name="100_F1", numbers=(1, 2, 3, 4, 5, 6)):
    d = tmp_path / "DCIM" / name
    d.mkdir(parents=True)
    for n in numbers:
        (d / f"DJI_20261215101500_{n:04d}_V.JPG").write_bytes(b"\xff\xd8photo%d\xff\xd9" % n)
    return d


def _run(tmp_path, flights, cards, jsons, id_photo=None, reader=None, cancel=None, dest=None):
    return organize_nexus(flights, cards, jsons, dest or tmp_path / "out", id_photo, reader or _exif(),
                          EXIFTOOL, lambda msg, frac: None, cancel or threading.Event())


def _setup(tmp_path, faces=(("A", "LE", 3), ("A", "SS", 3)), numbers=(1, 2, 3, 4, 5, 6), **kw):
    j = write(tmp_path, "1.json", flight_json(1, "F1", list(faces), 1, **kw))
    return read_flights([j]), [_card(tmp_path, numbers=numbers)], [j]


def test_copies_into_blade_and_face_folders_scan_wtg_understands(tmp_path):
    flights, cards, jsons = _setup(tmp_path)
    insp = _run(tmp_path, flights, cards, jsons)
    wtg = scan_wtg(insp.folder)
    assert sorted(wtg.blades["A"]) == ["LE", "SS"] and len(wtg.blades["A"]["LE"]) == 3
    src = {p.name: p for p in cards[0].iterdir()}
    copied = [(src[s.path.name], s.path) for s in insp.shots]
    assert len(copied) == 6
    assert all(a.read_bytes() == b.read_bytes() for a, b in copied)          # byte a byte
    assert (insp.folder / "1.json").is_file()
    assert [s.order for s in insp.face("A", "LE")] == [0, 1, 2]
    assert insp.face("A", "LE")[0].path.parent.name == "LeadingEdge"
    assert insp.source == "nexus_app" and insp.turbine == "T01" and insp.blade_length_m == 82.0


def test_superseded_pass_goes_to_descartadas_and_is_not_scanned(tmp_path):
    j1 = write(tmp_path, "1.json", flight_json(1, "F1", [("A", "SS", [1, 2])], 1))
    j2 = write(tmp_path, "2.json", flight_json(2, "F2", [("A", "SS", [1, 2, 3])], 1, previous=[1]))
    flights = read_flights([j1, j2])
    c1 = _card(tmp_path, "100_F1", (1, 2))
    c2 = tmp_path / "DCIM" / "101_F2"
    c2.mkdir()
    for n in (1, 2, 3):
        (c2 / f"DJI_20261215101500_{n:04d}_V.JPG").write_bytes(b"flight2-%d" % n)
    insp = _run(tmp_path, flights, [c1, c2], [j1, j2])
    dis = insp.folder / DISCARDED_DIR / "A_SuctionSide_vuelo1"
    assert sorted(p.name for p in dis.iterdir()) == [
        "DJI_20261215101500_0001_V.JPG", "DJI_20261215101500_0002_V.JPG"]
    assert len(scan_wtg(insp.folder).blades["A"]["SS"]) == 3
    assert len(insp.shots) == 3 and all(DISCARDED_DIR not in s.path.parts for s in insp.shots)


def test_second_import_copies_only_what_is_missing(tmp_path):
    flights, cards, jsons = _setup(tmp_path)
    first = _run(tmp_path, flights, cards, jsons)
    kept_file, gone_file = first.shots[0].path, first.shots[1].path
    os.utime(kept_file, (1_000_000_000, 1_000_000_000))
    gone_file.unlink()
    second = _run(tmp_path, flights, cards, jsons)
    assert kept_file.stat().st_mtime == 1_000_000_000      # lo ya copiado no se toca
    assert gone_file.is_file() and gone_file.read_bytes() == (cards[0] / gone_file.name).read_bytes()
    assert len(list(second.folder.rglob("*.JPG"))) == 6    # sin duplicados
    assert not list(second.folder.rglob("*.tmp"))


def test_second_import_recopies_a_file_with_a_different_size(tmp_path):
    flights, cards, jsons = _setup(tmp_path)
    first = _run(tmp_path, flights, cards, jsons)
    first.shots[0].path.write_bytes(b"parcial")
    _run(tmp_path, flights, cards, jsons)
    assert first.shots[0].path.read_bytes() == (cards[0] / first.shots[0].path.name).read_bytes()


def test_card_folder_is_never_modified(tmp_path):
    flights, cards, jsons = _setup(tmp_path)
    snap = lambda: sorted((p.name, p.stat().st_size, p.stat().st_mtime) for p in cards[0].parent.rglob("*"))
    before = snap()
    _run(tmp_path, flights, cards, jsons)
    assert snap() == before


def test_id_photo_found_by_suffix_in_sibling_folder(tmp_path):
    flights, cards, jsons = _setup(tmp_path)
    sibling = cards[0].parent / "DJI_001"
    sibling.mkdir()
    idp = sibling / "DJI_20261215100000_0001_ID.JPG"
    idp.write_bytes(b"id-photo")
    os.utime(idp, (1_000, 1_000))                           # antes de las fotos de pala
    assert find_card_id_photo(flights, cards) == idp
    insp = _run(tmp_path, flights, cards, jsons)
    assert has_id_photo(insp.folder)
    assert scan_wtg(insp.folder).id_photo.read_bytes() == b"id-photo"
    assert not any("identificación" in w for w in insp.warnings)


def test_id_photo_from_header_expected_name(tmp_path):
    data = flight_json(1, "F1", [("A", "LE", 3)], 1)
    data["idPhoto"] = {"expectedFileName": "DJI_20261215100000_0001", "dirNo": 100, "fileNo": 1, "time": "x"}
    j = write(tmp_path, "1.json", data)
    flights = read_flights([j])
    card = _card(tmp_path, numbers=(1, 2, 3))
    sibling = card.parent / "DJI_001"
    sibling.mkdir()
    (sibling / "DJI_20261215100000_0001_V.JPG").write_bytes(b"header-id")
    assert find_card_id_photo(flights, [card]).name == "DJI_20261215100000_0001_V.JPG"


def test_blade_photo_is_never_the_id_photo(tmp_path):
    flights, cards, jsons = _setup(tmp_path)
    assert find_card_id_photo(flights, cards) is None
    insp = _run(tmp_path, flights, cards, jsons)
    assert has_id_photo(insp.folder) is False
    assert scan_wtg(insp.folder).id_photo is None
    assert not list(insp.folder.glob("*.JPG"))
    assert any("Falta la foto de identificación de la turbina." == w for w in insp.warnings)


def test_explicit_id_photo_is_copied(tmp_path):
    flights, cards, jsons = _setup(tmp_path)
    mine = tmp_path / "mi_id.jpg"
    mine.write_bytes(b"mine")
    insp = _run(tmp_path, flights, cards, jsons, id_photo=mine)
    assert scan_wtg(insp.folder).id_photo.read_bytes() == b"mine"
    assert not any("identificación" in w for w in insp.warnings)


def test_set_id_photo_copies_into_id_folder(tmp_path):
    folder = tmp_path / "T01"
    folder.mkdir()
    src = tmp_path / "x.JPG"
    src.write_bytes(b"abc")
    out = set_id_photo(folder, src)
    assert out == folder / "T01_ID" / "x.JPG" and out.read_bytes() == b"abc" and src.is_file()
    assert has_id_photo(folder)


def test_sidecar_roundtrip(tmp_path):
    flights, cards, jsons = _setup(tmp_path, sensor=3.2)
    insp = _run(tmp_path, flights, cards, jsons)
    path = save_sidecar(insp)
    assert path.name == SIDECAR and not is_result_json(path)
    back = load_inspection(insp.folder)
    assert back.shots == insp.shots and back.warnings == insp.warnings and back.source == insp.source
    assert (back.turbine, back.blade_length_m, back.folder) == (insp.turbine, insp.blade_length_m, insp.folder)


def test_sidecar_with_missing_photo_is_an_error(tmp_path):
    flights, cards, jsons = _setup(tmp_path)
    insp = _run(tmp_path, flights, cards, jsons)
    save_sidecar(insp)
    insp.shots[0].path.unlink()
    with pytest.raises(SourceError) as e:
        load_inspection(insp.folder)
    assert insp.shots[0].path.name in str(e.value)


def test_sidecar_pointing_outside_the_folder_is_an_error(tmp_path):
    flights, cards, jsons = _setup(tmp_path)
    insp = _run(tmp_path, flights, cards, jsons)
    path = save_sidecar(insp)
    path.write_text(path.read_text(encoding="utf-8").replace("A/LeadingEdge/", "../../", 1), encoding="utf-8")
    with pytest.raises(SourceError):
        load_inspection(insp.folder)


def test_load_inspection_falls_back_to_excel(tmp_path):
    from test_singlestop_excel_source import make_folder, row
    rows = [row("A", "LE", f"x_image{n}wp{n}.jpg", lat=40.0 + n * 1e-5, alt=100.0 + n) for n in (1, 2, 3)]
    folder = make_folder(tmp_path, rows)
    insp = load_inspection(folder)
    assert insp.source == "excel_folder" and len(insp.shots) == 3


def test_doubtful_shot_is_marked(tmp_path):
    flights, cards, jsons = _setup(tmp_path)
    insp = _run(tmp_path, flights, cards, jsons, reader=_exif(late={2: 10}))
    marked = {s.path.name: s.doubtful for s in insp.shots}
    assert "hora" in marked["DJI_20261215101500_0002_V.JPG"]
    assert [n for n, d in marked.items() if d] == ["DJI_20261215101500_0002_V.JPG"]


def test_cancel_stops_between_files_and_keeps_what_was_copied(tmp_path):
    flights, cards, jsons = _setup(tmp_path)
    cancel = threading.Event()
    calls = []

    def progress(msg, frac):
        calls.append(msg)
        if len(calls) == 3:
            cancel.set()

    with pytest.raises(SourceError, match="Importación cancelada."):
        organize_nexus(flights, cards, jsons, tmp_path / "out", None, _exif(), EXIFTOOL, progress, cancel)
    left = list((tmp_path / "out").rglob("*.JPG"))
    assert 0 < len(left) < 6


def test_turbine_name_is_sanitized(tmp_path):
    j = write(tmp_path, "1.json", flight_json(1, "F1", [("A", "LE", 3)], 1, turbine='T:01/x. '))
    flights = read_flights([j])
    insp = _run(tmp_path, flights, [_card(tmp_path, numbers=(1, 2, 3))], [j])
    assert insp.folder.name == "T_01_x" and insp.turbine == "T:01/x."


def test_organize_writes_the_sidecar_so_the_folder_can_be_reopened(tmp_path):
    flights, cards, jsons = _setup(tmp_path, sensor=3.2)
    insp = _run(tmp_path, flights, cards, jsons)
    assert (insp.folder / SIDECAR).is_file()
    back = load_inspection(insp.folder)
    assert back.shots == insp.shots and back.source == insp.source and back.warnings == insp.warnings


def test_set_id_photo_moves_previous_photos_to_descartadas(tmp_path):
    folder = tmp_path / "T01"
    folder.mkdir()
    a, b = tmp_path / "a.JPG", tmp_path / "b.JPG"
    a.write_bytes(b"first")
    b.write_bytes(b"second")
    set_id_photo(folder, a)
    out = set_id_photo(folder, b)
    assert [p.name for p in (folder / "T01_ID").iterdir()] == ["b.JPG"] and out.read_bytes() == b"second"
    assert scan_wtg(folder).id_photo == out
    assert (folder / DISCARDED_DIR / "ID_anteriores" / "a.JPG").read_bytes() == b"first"
    # una tercera con el nombre de la ya archivada: se sufija
    a.write_bytes(b"third!")
    set_id_photo(folder, a)
    set_id_photo(folder, b)
    names = sorted(p.name for p in (folder / DISCARDED_DIR / "ID_anteriores").iterdir())
    assert names == ["a.JPG", "a_1.JPG", "b.JPG"]


def test_set_id_photo_same_photo_again_is_a_noop(tmp_path):
    folder = tmp_path / "T01"
    folder.mkdir()
    a = tmp_path / "a.JPG"
    a.write_bytes(b"first")
    out = set_id_photo(folder, a)
    os.utime(out, (1_000_000_000, 1_000_000_000))
    set_id_photo(folder, a)
    assert out.stat().st_mtime == 1_000_000_000
    assert not (folder / DISCARDED_DIR).exists()


def test_same_photo_name_from_two_cards_is_renamed_not_overwritten(tmp_path):
    j = write(tmp_path, "1.json", flight_json(1, "F1", [("A", "LE", 2)], 1))
    flights = read_flights([j])
    c1, c2 = tmp_path / "DCIM" / "F1a", tmp_path / "DCIM" / "F1b"
    c1.mkdir(parents=True)
    c2.mkdir()
    # misma carpeta del JSON en ambas tarjetas: la foto 1 está en la primera y la 2 en la segunda con el mismo nombre
    (c1 / "DJI_20261215101500_0001_V.JPG").write_bytes(b"one")
    (c2 / "DJI_20261215101500_0002_V.JPG").write_bytes(b"two")
    # fuerza la colisión: ambos orígenes distintos con el mismo nombre de destino
    from nexus_desktop.singlestop import organize as org
    real = org.match_files

    def fake(fl, cards):
        kept, sup, un, w = real(fl, cards)
        other = tmp_path / "otra" / "DJI_20261215101500_0001_V.JPG"
        other.parent.mkdir(exist_ok=True)
        other.write_bytes(b"different-content")
        kept[2] = other
        return kept, sup, un, w
    org.match_files = fake
    try:
        insp = _run(tmp_path, flights, [c1, c2], [j])
        again = _run(tmp_path, flights, [c1, c2], [j])
    finally:
        org.match_files = real
    paths = [s.path for s in insp.face("A", "LE")]
    assert len({p.name for p in paths}) == 2 and paths[1].name == "DJI_20261215101500_0001_V_1.JPG"
    assert paths[0].read_bytes() == b"one" and paths[1].read_bytes() == b"different-content"
    assert any("_V_1.JPG" in w for w in insp.warnings)
    assert [s.path for s in again.face("A", "LE")] == paths          # reimportación idempotente
    assert len(list(insp.folder.rglob("*.JPG"))) == 2


def test_json_files_with_the_same_name_are_renamed(tmp_path):
    flights, cards, _ = _setup(tmp_path)
    a, b = tmp_path / "x" / "r.json", tmp_path / "y" / "r.json"
    a.parent.mkdir()
    b.parent.mkdir()
    a.write_text("{\"a\": 1}", encoding="utf-8")
    b.write_text("{\"b\": 2222}", encoding="utf-8")
    insp = _run(tmp_path, flights, cards, [a, b])
    assert (insp.folder / "r.json").read_text(encoding="utf-8") == "{\"a\": 1}"
    assert (insp.folder / "r_1.json").read_text(encoding="utf-8") == "{\"b\": 2222}"
    assert any("r_1.json" in w for w in insp.warnings)


def test_copy_failure_is_a_spanish_source_error(tmp_path, monkeypatch):
    flights, cards, jsons = _setup(tmp_path)

    def boom(src, dst, **kw):
        raise OSError(28, "No queda espacio en el dispositivo")
    monkeypatch.setattr("shutil.copy2", boom)
    with pytest.raises(SourceError) as e:
        _run(tmp_path, flights, cards, jsons)
    assert str(e.value).startswith("No se pudo copiar «") and "No queda espacio" in str(e.value)
    assert isinstance(e.value.__cause__, OSError)
    assert not list((tmp_path / "out").rglob("*.tmp"))


def test_set_id_photo_failed_copy_leaves_the_folder_as_it_was(tmp_path, monkeypatch):
    folder = tmp_path / "T01"
    folder.mkdir()
    a, b = tmp_path / "a.JPG", tmp_path / "b.JPG"
    a.write_bytes(b"first")
    b.write_bytes(b"second")
    set_id_photo(folder, a)

    def boom(src, dst, **kw):
        raise OSError(13, "Acceso denegado")
    monkeypatch.setattr("shutil.copy2", boom)
    with pytest.raises(SourceError, match="Acceso denegado"):
        set_id_photo(folder, b)
    assert [p.name for p in (folder / "T01_ID").iterdir()] == ["a.JPG"]
    assert not (folder / DISCARDED_DIR).exists()


def test_set_id_photo_drops_the_missing_id_warning_from_the_sidecar(tmp_path):
    flights, cards, jsons = _setup(tmp_path)
    insp = _run(tmp_path, flights, cards, jsons)
    assert any("Falta la foto de identificación" in w for w in load_inspection(insp.folder).warnings)
    mine = tmp_path / "id.jpg"
    mine.write_bytes(b"id")
    set_id_photo(insp.folder, mine)
    assert not any("identificación" in w for w in load_inspection(insp.folder).warnings)
    import json
    assert not any("identificación" in w for w in json.loads((insp.folder / SIDECAR).read_text("utf-8"))["warnings"])


def test_reimport_after_a_later_flight_moves_superseded_photos_out_of_the_blade_folder(tmp_path):
    j1 = write(tmp_path, "1.json", flight_json(1, "F1", [("A", "SS", [1, 2])], 1))
    c1 = _card(tmp_path, "100_F1", (1, 2))
    first = _run(tmp_path, read_flights([j1]), [c1], [j1])
    old = [s.path for s in first.face("A", "SS")]
    assert len(scan_wtg(first.folder).blades["A"]["SS"]) == 2
    j2 = write(tmp_path, "2.json", flight_json(2, "F2", [("A", "SS", [1, 2, 3])], 1, previous=[1]))
    c2 = tmp_path / "DCIM" / "101_F2"
    c2.mkdir()
    for n in (1, 2, 3):
        (c2 / f"DJI_20261215101500_{n:04d}_V.JPG").write_bytes(b"\xff\xd8fligh%d\xff\xd9" % n)
    second = _run(tmp_path, read_flights([j1, j2]), [c1, c2], [j1, j2])
    dis = second.folder / DISCARDED_DIR / "A_SuctionSide_vuelo1"
    assert sorted(p.name for p in dis.iterdir()) == [p.name for p in old]
    assert all(p.read_bytes().startswith(b"\xff\xd8photo") for p in dis.iterdir())   # lo movido es el vuelo 1
    scanned = scan_wtg(second.folder).blades["A"]["SS"]
    assert len(scanned) == 3 and all(b"fligh" in p.read_bytes() for p in scanned)   # mismo nombre y tamaño que el vuelo 1


def test_sidecar_with_absolute_path_is_rejected(tmp_path):
    flights, cards, jsons = _setup(tmp_path)
    insp = _run(tmp_path, flights, cards, jsons)
    path = save_sidecar(insp)
    import json
    data = json.loads(path.read_text("utf-8"))
    data["shots"][0]["file"] = str(insp.shots[0].path.resolve())      # existe y está dentro, pero es absoluta
    path.write_text(json.dumps(data), encoding="utf-8")
    with pytest.raises(SourceError, match="absoluta"):
        load_inspection(insp.folder)


def test_photo_without_exif_time_is_not_doubtful(tmp_path):
    flights, cards, jsons = _setup(tmp_path)
    insp = _run(tmp_path, flights, cards, jsons, reader=_exif(skip={2}))
    assert all(s.doubtful is None for s in insp.shots)
    insp = _run(tmp_path, flights, cards, jsons, reader=lambda paths, exiftool, cancel=None: {})
    assert all(s.doubtful is None for s in insp.shots)


def test_id_photo_fallback_without_matched_first_photo_returns_none(tmp_path):
    flights, cards, _ = _setup(tmp_path)
    sibling = cards[0].parent / "DJI_001"
    sibling.mkdir()
    (sibling / "DJI_20261215100000_0001_ID.JPG").write_bytes(b"other turbine")
    for f in cards[0].iterdir():        # ninguna foto de pala en la tarjeta: no hay con qué acotar
        f.unlink()
    assert find_card_id_photo(flights, cards) is None
