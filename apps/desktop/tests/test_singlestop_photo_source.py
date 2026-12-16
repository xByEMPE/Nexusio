"""Origen «carpeta de fotos» de Single Stop: sin Excel ni archivos de Nexus App, la inspección sale de
los metadatos de cada foto (aquí con un lector de EXIF falso)."""
from pathlib import Path

import pytest

from nexus_desktop.hermes import excel as xl
from nexus_desktop.hermes import telemetry as tel
from nexus_desktop.singlestop.excel_source import SourceError, load_excel_folder
from nexus_desktop.singlestop.model import DIST_MEASURED, SOURCE_EXCEL, SOURCE_NEXUS, SOURCE_PHOTOS
from nexus_desktop.singlestop.organize import load_inspection
from nexus_desktop.singlestop.photo_source import load_photo_folder, read_photo_shots
from tests.test_singlestop_excel_source import _tilted, _vertical, make_folder, row
from tests.test_singlestop_nexus_source import flight_json, write

EXIFTOOL = Path("exiftool.exe")
SIDES = {"LE": "LeadingEdge", "TE": "TrailingEdge", "PS": "PressureSide", "SS": "SuctionSide"}


def meta(lat=40.0, lon=-3.0, alt=100.0, pitch=-10.0, roll=0.5, yaw=150.0, dist=10.2,
         time="2026:09:08 08:00:00", subsec=None, **extra):
    m = {"GPSLatitude": lat, "GPSLongitude": lon, "GPSAltitude": alt, "GimbalPitchDegree": pitch,
         "GimbalRollDegree": roll, "GimbalYawDegree": yaw, "LRFTargetDistance": dist, "DateTimeOriginal": time}
    if subsec is not None:
        m["SubSecTimeOriginal"] = subsec
    m.update(extra)
    return {k: v for k, v in m.items() if v is not None}


def photo_folder(tmp_path, metas: dict, name="WTG-07"):
    """Carpeta solo con fotos: {(pala, cara, nombre): metadatos|None} -> (carpeta, lector falso)."""
    folder = tmp_path / name
    by_path = {}
    for (blade, face, file), m in metas.items():
        d = folder / blade / SIDES[face]
        d.mkdir(parents=True, exist_ok=True)
        (d / file).write_bytes(b"\xff\xd8\xff\xd9")
        by_path[d / file] = m
    id_dir = folder / f"{name}_ID"
    id_dir.mkdir(parents=True, exist_ok=True)
    (id_dir / "DJI_0001_V_ID.JPG").write_bytes(b"\xff\xd8\xff\xd9")
    calls = []

    def reader(paths, exiftool, cancel=None):
        calls.append(list(paths))
        return {Path(p): by_path.get(Path(p)) for p in paths}

    reader.calls = calls
    return folder, reader


def field_name(n: int) -> str:
    return f"DJI_20260908080{n % 10}{n:02d}_{n:04d}_V.JPG"


def tilted_face(blade, face, n=4, start=0, **kw):
    """Fotos de una cara inclinada, con hora creciente."""
    return {(blade, face, field_name(start + i)): meta(lat=40.0 + 0.0001 * i, alt=100.0 + 0.5 * i,
                                                       time=f"2026:09:08 08:{start + i:02d}:00", **kw)
            for i in range(n)}


# --- valores ----------------------------------------------------------------------------------

def test_shots_come_from_the_photo_metadata(tmp_path):
    folder, reader = photo_folder(tmp_path, {("A", "LE", "DJI_0001.JPG"): meta(dist=10.234, roll=1.5)})
    insp = load_photo_folder(folder, EXIFTOOL, reader)
    assert insp.source == SOURCE_PHOTOS == "photo_folder"
    assert insp.turbine == "WTG-07" and insp.blade_length_m is None and insp.folder == folder
    (s,) = insp.shots
    assert (s.blade, s.face, s.order, s.path) == ("A", "LE", 0, folder / "A" / "LeadingEdge" / "DJI_0001.JPG")
    assert (s.lat, s.lon, s.alt_m) == (40.0, -3.0, 100.0)
    assert (s.pitch_deg, s.roll_deg, s.yaw_deg) == (-10.0, 1.5, 150.0)
    assert (s.distance_m, s.distance_kind) == (10.234, DIST_MEASURED)  # sin blindado: > 7 m se conserva
    assert s.root_m is None and s.doubtful is None
    assert not insp.warnings
    assert reader.calls and all("_ID" not in str(p) for p in reader.calls[0])  # la foto _ID no se lee


def test_values_are_read_and_formatted_like_the_excel_writer(tmp_path):
    folder, reader = photo_folder(tmp_path, {
        ("A", "LE", "a.JPG"): meta(pitch="-12.30", yaw="-148.60", roll="+0.50", alt=612.5, dist=10.37),
        ("A", "LE", "b.JPG"): meta(pitch=None, yaw=None, roll=200.0, CameraPitch=-95.0, FlightYawDegree=40.0,
                                   time="2026:09:08 08:00:01"),
    })
    a, b = load_photo_folder(folder, EXIFTOOL, reader).face("A", "LE")
    assert (a.pitch_deg, a.yaw_deg, a.roll_deg, a.alt_m, a.distance_m) == (-12.3, 211.4, 0.5, 612.5, 10.37)
    assert (a.lat, a.lon) == (40.0, -3.0)
    # alias de la cámara y rumbo del dron (solo sin rumbo del gimbal); alabeo recortado a ±180
    assert (b.pitch_deg, b.yaw_deg, b.roll_deg) == (-95.0, 40.0, 180.0)


def test_missing_or_zero_distance_and_missing_angles_are_none(tmp_path):
    folder, reader = photo_folder(tmp_path, {
        ("A", "LE", "a.JPG"): meta(dist=0.0),
        ("A", "LE", "b.JPG"): meta(dist=None, pitch=None, roll=None, yaw=None, time="2026:09:08 08:00:01"),
    })
    insp = load_photo_folder(folder, EXIFTOOL, reader)
    a, b = insp.face("A", "LE")
    assert (a.distance_m, a.distance_kind) == (None, None)
    assert (b.distance_m, b.distance_kind, b.pitch_deg, b.roll_deg, b.yaw_deg) == (None, None, None, None, None)
    dist_warn = [w for w in insp.warnings if w.startswith("2 foto(s) sin distancia del láser")]
    assert len(dist_warn) == 1 and "a.JPG" in dist_warn[0] and "no se podrán medir tamaños" in dist_warn[0]
    assert any(w.startswith("1 foto(s) sin rumbo o inclinación") and "b.JPG" in w for w in insp.warnings)


# --- orden ------------------------------------------------------------------------------------

def test_order_is_capture_time_with_subseconds_then_name(tmp_path):
    folder, reader = photo_folder(tmp_path, {
        ("A", "LE", "z_first.JPG"): meta(time="2026:09:08 08:00:00", subsec="10"),
        ("A", "LE", "a_second.JPG"): meta(time="2026:09:08 08:00:00", subsec="90"),
        ("A", "LE", "m_third.JPG"): meta(time="2026:09:08 08:00:05"),
        ("A", "LE", "b_tie.JPG"): meta(time="2026:09:08 08:00:07"),
        ("A", "LE", "c_tie.JPG"): meta(time="2026:09:08 08:00:07"),
        ("A", "LE", "x_image2.JPG"): meta(time=None),     # sin hora: al final, por `_sort_key`
        ("A", "LE", "y_image10.JPG"): None,
    })
    shots = load_photo_folder(folder, EXIFTOOL, reader).face("A", "LE")
    assert [s.path.name for s in shots] == ["z_first.JPG", "a_second.JPG", "m_third.JPG", "b_tie.JPG",
                                            "c_tie.JPG", "x_image2.JPG", "y_image10.JPG"]
    assert [s.order for s in shots] == list(range(7))


def test_composite_subsecond_time_is_used(tmp_path):
    folder, reader = photo_folder(tmp_path, {
        ("A", "LE", "a.JPG"): meta(time=None, SubSecDateTimeOriginal="2026:09:08 08:00:00.75+02:00"),
        ("A", "LE", "b.JPG"): meta(time=None, SubSecDateTimeOriginal="2026:09:08 08:00:00.25+02:00"),
    })
    assert [s.path.name for s in load_photo_folder(folder, EXIFTOOL, reader).face("A", "LE")] == ["b.JPG", "a.JPG"]


# --- avisos y errores -------------------------------------------------------------------------

def test_photos_without_metadata_or_gps_are_kept_and_warned(tmp_path):
    metas = tilted_face("A", "LE", n=3)
    metas.update({("A", "TE", f"nometa{i}.JPG"): None for i in range(4)})
    metas.update({("A", "PS", "nogps.JPG"): meta(lat=None, lon=None),
                  ("A", "PS", "zero.JPG"): meta(lat=0.0, lon=0.0, time="2026:09:08 08:00:01")})
    folder, reader = photo_folder(tmp_path, metas)
    insp = load_photo_folder(folder, EXIFTOOL, reader)
    assert len(insp.shots) == 9
    nometa = insp.face("A", "TE")
    assert all(s.lat is None and s.pitch_deg is None and s.distance_m is None and s.alt_m is None for s in nometa)
    no_gps = insp.face("A", "PS")
    assert all(s.lat is None and s.lon is None and s.alt_m is None for s in no_gps)  # sin GPS, sin altitud
    meta_warn = [w for w in insp.warnings if "sin metadatos legibles" in w]
    gps_warn = [w for w in insp.warnings if "sin posición GPS" in w]
    assert len(meta_warn) == 1 and meta_warn[0].startswith("4 foto(s)") and meta_warn[0].count("nometa") == 3
    assert "…" in meta_warn[0]
    assert len(gps_warn) == 1 and gps_warn[0].startswith("2 foto(s)") and "nogps.JPG" in gps_warn[0] \
        and "zero.JPG" in gps_warn[0]


def test_no_photo_with_gps_is_an_error(tmp_path):
    folder, reader = photo_folder(tmp_path, {("A", "LE", "a.JPG"): meta(lat=None, lon=None),
                                             ("A", "TE", "b.JPG"): None})
    with pytest.raises(SourceError) as e:
        load_photo_folder(folder, EXIFTOOL, reader)
    assert "GPS" in str(e.value) and "Nexus App" in str(e.value)


def test_standard_looking_folder_is_rejected(tmp_path):
    metas = {}
    for blade in ("A", "B", "C"):
        metas.update({(blade, "LE", f"{blade}{i}.JPG"): meta(alt=100.0 + 10 * i, time=f"2026:09:08 08:00:0{i}")
                      for i in range(4)})
    folder, reader = photo_folder(tmp_path, metas)
    with pytest.raises(SourceError, match="parece una inspección Standard"):
        load_photo_folder(folder, EXIFTOOL, reader)


def test_folder_without_blade_photos_is_an_error_without_reading(tmp_path):
    folder, reader = photo_folder(tmp_path, {})
    with pytest.raises(SourceError, match="fotos de palas"):
        load_photo_folder(folder, EXIFTOOL, reader)
    assert reader.calls == []


def test_missing_exiftool_is_explained(tmp_path):
    folder, reader = photo_folder(tmp_path, tilted_face("A", "LE"))
    with pytest.raises(SourceError, match="No se encontró exiftool"):
        load_photo_folder(folder, None, reader)

    def gone(paths, exiftool, cancel=None):
        raise FileNotFoundError(exiftool)

    with pytest.raises(SourceError, match="No se encontró exiftool"):
        load_photo_folder(folder, EXIFTOOL, gone)


# --- load_inspection: qué origen se usa -------------------------------------------------------

def test_load_inspection_uses_the_photos_when_there_is_no_excel(tmp_path):
    folder, reader = photo_folder(tmp_path, tilted_face("A", "LE"))
    insp = load_inspection(folder, exiftool=EXIFTOOL, exif_reader=reader)
    assert insp.source == SOURCE_PHOTOS and len(insp.shots) == 4


def test_folder_with_an_inspection_excel_still_uses_the_excel(tmp_path):
    folder = make_folder(tmp_path, _tilted("A") + _vertical("B") + _tilted("C"))

    def reader(*_a, **_k):
        raise AssertionError("no debe leer EXIF")

    insp = load_inspection(folder, exiftool=EXIFTOOL, exif_reader=reader)
    assert insp.source == SOURCE_EXCEL and len(insp.shots) == 12


def test_excel_folder_without_exiftool_still_loads(tmp_path):
    folder = make_folder(tmp_path, [row("A", "LE", f"x_image{n}.jpg", lat=40.0 + n * 1e-5) for n in (1, 2, 3)])
    assert load_inspection(folder).source == SOURCE_EXCEL


def test_raw_nexus_result_folder_keeps_the_no_excel_message(tmp_path):
    folder, reader = photo_folder(tmp_path, tilted_face("A", "LE"))
    write(folder, "vuelo1.json", flight_json(1, "100_F1", [("A", "LE", 2)], 1, turbine="WTG-07"))
    with pytest.raises(SourceError, match="^No se encontró el Excel"):
        load_inspection(folder, exiftool=EXIFTOOL, exif_reader=reader)
    assert reader.calls == []


def test_nexus_sidecar_folder_is_unchanged(tmp_path):
    from tests.test_singlestop_ui import ss_folder
    folder = ss_folder(tmp_path)

    def reader(*_a, **_k):
        raise AssertionError("no debe leer EXIF")

    insp = load_inspection(folder, exiftool=EXIFTOOL, exif_reader=reader)
    assert insp.source == SOURCE_NEXUS and insp.blade_length_m == 82.0


# --- Excel de la inspección: se escribe y al reabrir da lo mismo -------------------------------

def _field_inspection(tmp_path):
    """Dos caras con nombres de campo cuyo orden alfabético NO es el de captura."""
    metas = {}
    for i, n in enumerate((7, 3, 9, 1)):        # hora creciente en este orden
        metas[("A", "LE", field_name(n))] = meta(lat=40.123456789 + 0.0001 * i, lon=-3.987654321 - 0.0001 * i,
                                                 alt=100.123456 + 0.5 * i, pitch=-2.8 - 0.1 * i, roll=0.3 * i,
                                                 yaw=148.6 + i, dist=9.521 + 0.25 * i,
                                                 time=f"2026:09:08 08:00:0{i}", subsec="5")
    for i, n in enumerate((5, 2, 8)):
        metas[("B", "PS", field_name(n))] = meta(lat=40.2 + 0.00001 * i, alt=150.0 + 3 * i, pitch=-66.4,
                                                 yaw=48.656 - i, dist=11.75, time=f"2026:09:08 09:00:0{i}")
    return photo_folder(tmp_path, metas)


def test_generate_single_stop_writes_the_excel_for_the_photo_origin(tmp_path):
    folder, reader = _field_inspection(tmp_path)
    insp = load_photo_folder(folder, EXIFTOOL, reader)
    res = xl.generate_single_stop(insp, EXIFTOOL, insp.turbine, reader=reader)
    assert res is not None and res.path == folder / "WTG-07_inspection_data.xlsx" and res.path.is_file()
    rows = xl.read_rows(res.path)
    assert len(rows) == len(insp.shots) == 7 and all(len(r) == 13 for r in rows)
    assert [r[12] for r in rows if r[2] == "B"] == [11.75] * 3   # distancias reales (> 7 m)
    assert res.substitutions == []


def test_reopening_the_folder_with_the_written_excel_gives_the_same_shots(tmp_path):
    folder, reader = _field_inspection(tmp_path)
    photos = load_photo_folder(folder, EXIFTOOL, reader)
    xl.generate_single_stop(photos, EXIFTOOL, photos.turbine, reader=reader)
    excel = load_inspection(folder, exiftool=EXIFTOOL,
                            exif_reader=lambda *_a, **_k: pytest.fail("con Excel no se lee EXIF"))
    assert excel.source == SOURCE_EXCEL and excel.turbine == photos.turbine
    assert excel.faces() == photos.faces()
    for blade, face in photos.faces():
        a, b = photos.face(blade, face), excel.face(blade, face)
        assert [s.path for s in a] == [s.path for s in b], (blade, face)
        assert [s.order for s in a] == [s.order for s in b]
        for x, y in zip(a, b):
            # el Excel guarda los números tal cual (sin redondeo): coordenadas y altitud incluidas
            for field in ("lat", "lon", "alt_m", "pitch_deg", "roll_deg", "yaw_deg", "distance_m"):
                assert getattr(y, field) == pytest.approx(getattr(x, field), abs=1e-6), (x.path.name, field)
            assert (y.distance_kind, y.root_m) == (x.distance_kind, x.root_m) == (DIST_MEASURED, None)


def test_excel_origin_orders_names_without_image_number_by_row_order(tmp_path):
    names = ["DJI_0007.JPG", "DJI_0003.JPG", "DJI_0009.JPG"]      # filas en orden de captura
    rows = [row("A", "LE", n, lat=40.0 + 1e-5 * i) for i, n in enumerate(names)]
    insp = load_excel_folder(make_folder(tmp_path, rows))
    assert [s.path.name for s in insp.face("A", "LE")] == names


def test_excel_origin_keeps_image_number_order(tmp_path):
    rows = [row("A", "LE", f"T01_A_LeadingEdge_01_image{n}wp{n + 2}.jpg") for n in (10, 2, 9)]
    insp = load_excel_folder(make_folder(tmp_path, rows))
    assert [s.path.name for s in insp.face("A", "LE")] == [
        "T01_A_LeadingEdge_01_image2wp4.jpg", "T01_A_LeadingEdge_01_image9wp11.jpg",
        "T01_A_LeadingEdge_01_image10wp12.jpg"]


# --- fotos que no sirven: sin orientación de la cámara ------------------------------------------

P1_META = {"Make": "DJI", "Model": "ZenmuseP1", "GimbalDegree": "-42,0,0", "FlightDegree": "1489,-5,4",
           "GPSLatitude": 62.32, "GPSLongitude": 15.74, "GPSAltitude": 556.2, "DateTimeOriginal": "2026:09:08 07:59:59"}


def test_makernote_gimbal_degree_is_not_read_as_orientation(tmp_path):
    folder, reader = photo_folder(tmp_path, {("A", "LE", "p1.jpg"): dict(P1_META)})
    (s,), _exif = read_photo_shots(folder, EXIFTOOL, reader)
    assert (s.pitch_deg, s.roll_deg, s.yaw_deg, s.distance_m) == (None, None, None, None)
    assert (s.lat, s.alt_m) == (62.32, 556.2)


def test_folder_without_camera_orientation_is_refused_with_counts_and_camera(tmp_path):
    metas = {("A", "LE", f"p{i}.jpg"): dict(P1_META, DateTimeOriginal=f"2026:09:08 08:00:0{i}") for i in range(3)}
    metas[("A", "LE", "ok.jpg")] = meta(Model="ZenmuseP1", time="2026:09:08 08:00:09")
    folder, reader = photo_folder(tmp_path, metas)
    with pytest.raises(SourceError) as e:
        load_photo_folder(folder, EXIFTOOL, reader)
    text = str(e.value)
    assert "3 de 4 fotos no traen la orientación de la cámara" in text and "(cámara: ZenmuseP1)" in text
    assert "Importar de Nexus App" in text and "Excel de datos de inspección" in text
    with pytest.raises(SourceError, match="3 de 4 fotos"):           # también por load_inspection
        load_inspection(folder, exiftool=EXIFTOOL, exif_reader=reader)


def test_unreadable_photos_count_as_without_orientation_and_no_model_is_omitted(tmp_path):
    metas = {("A", "LE", f"n{i}.jpg"): None for i in range(2)}
    metas[("A", "LE", "gps.jpg")] = meta(pitch=None, yaw=None)
    folder, reader = photo_folder(tmp_path, metas)
    with pytest.raises(SourceError) as e:
        load_photo_folder(folder, EXIFTOOL, reader)
    assert "3 de 3 fotos no traen la orientación" in str(e.value) and "cámara:" not in str(e.value)


def test_half_of_the_photos_with_orientation_is_enough(tmp_path):
    metas = {("A", "LE", f"a{i}.jpg"): meta(time=f"2026:09:08 08:00:0{i}") for i in range(2)}
    metas.update({("A", "LE", f"b{i}.jpg"): meta(pitch=None, time=f"2026:09:08 08:00:5{i}") for i in range(2)})
    folder, reader = photo_folder(tmp_path, metas)
    insp = load_photo_folder(folder, EXIFTOOL, reader)
    assert any(w.startswith("2 foto(s) sin rumbo o inclinación") for w in insp.warnings)


def test_field_photos_with_xmp_load_end_to_end(tmp_path):
    """Fotos como las de un Matrice 4E: XMP de DJI (ángulos como texto con signo), láser y GPS."""
    def xmp(i):
        return {"Make": "DJI", "Model": "M4E", "GPSLatitude": 40.1 + 1e-5 * i, "GPSLongitude": -3.2,
                "GPSAltitude": 612.5 + 0.4 * i, "RelativeAltitude": "+80.10", "GimbalPitchDegree": "-12.30",
                "GimbalYawDegree": "+148.60", "GimbalRollDegree": "+0.00", "LRFTargetDistance": 10.37 + 0.01 * i,
                "LRFStatus": "Normal", "DateTimeOriginal": f"2026:12:15 10:15:{10 + i:02d}",
                "SubSecTimeOriginal": "250"}
    names = [f"DJI_20261215101{5 + i}_{i + 1:04d}_V.JPG" for i in range(4)]
    folder, reader = photo_folder(tmp_path, {("A", "LE", n): xmp(i) for i, n in enumerate(names)})
    insp = load_inspection(folder, exiftool=EXIFTOOL, exif_reader=reader)
    assert insp.source == SOURCE_PHOTOS and not insp.warnings
    shots = insp.face("A", "LE")
    assert [s.path.name for s in shots] == names
    for i, s in enumerate(shots):
        assert (s.pitch_deg, s.yaw_deg, s.roll_deg) == (-12.3, 148.6, 0.0)
        assert s.distance_m == pytest.approx(10.37 + 0.01 * i) and s.distance_kind == DIST_MEASURED
        assert s.lat == pytest.approx(40.1 + 1e-5 * i) and s.alt_m == pytest.approx(612.5 + 0.4 * i)
        assert s.root_m is None


# --- reabrir con el Excel escrito: los datos que faltan siguen faltando --------------------------

def _reopen(folder, reader):
    photos = load_photo_folder(folder, EXIFTOOL, reader)
    res = xl.generate_single_stop(photos, EXIFTOOL, photos.turbine, reader=reader)
    excel = load_inspection(folder, exiftool=EXIFTOOL,
                            exif_reader=lambda *_a, **_k: pytest.fail("con Excel no se lee EXIF"))
    return photos, excel, xl.read_rows(res.path)


def _same_inputs(photos, excel):
    assert excel.source == SOURCE_EXCEL and excel.faces() == photos.faces()
    for blade, face in photos.faces():
        assert excel.face(blade, face) == photos.face(blade, face), (blade, face)   # Shot completos


def test_reopen_keeps_missing_pitch_yaw_and_roll_empty(tmp_path):
    metas = tilted_face("A", "LE", n=4)
    names = sorted(metas)
    metas[names[0]] = {k: v for k, v in metas[names[0]].items() if k != "GimbalPitchDegree"}
    metas[names[1]] = {k: v for k, v in metas[names[1]].items() if k != "GimbalYawDegree"}
    metas[names[2]] = {k: v for k, v in metas[names[2]].items() if k != "GimbalRollDegree"}
    folder, reader = photo_folder(tmp_path, metas)
    photos, excel, rows = _reopen(folder, reader)
    _same_inputs(photos, excel)
    first, second, third, fourth = excel.face("A", "LE")
    assert first.pitch_deg is None and second.yaw_deg is None and third.roll_deg is None
    assert fourth.pitch_deg == -10.0 and fourth.yaw_deg == 150.0 and fourth.roll_deg == 0.5
    cells = {r[4].rsplit("/", 1)[-1]: r[8:11] for r in rows}
    assert cells[names[0][2]][0] is None and cells[names[1][2]][2] is None and cells[names[2][2]][1] is None


def test_face_without_any_angles_is_the_same_after_reopening(tmp_path):
    metas = tilted_face("A", "TE", n=4)
    metas.update({k: meta(pitch=None, yaw=None, roll=None, lat=40.0 + 0.0001 * i, time=f"2026:09:08 09:0{i}:00")
                  for i, k in enumerate(("A", "LE", f"x{i}.JPG") for i in range(3))})
    folder, reader = photo_folder(tmp_path, metas)
    photos, excel, _rows = _reopen(folder, reader)
    _same_inputs(photos, excel)
    assert all(s.pitch_deg is None and s.yaw_deg is None and s.roll_deg is None for s in excel.face("A", "LE"))


def test_empty_angle_cells_are_zero_for_the_upload_and_never_written_back(tmp_path):
    from nexus_desktop.domain.wtg_folder import scan_wtg
    from nexus_desktop.hermes import plan as planmod
    metas = tilted_face("A", "LE", n=2)
    first = sorted(metas)[0]
    metas[first] = meta(pitch=None, yaw=None, roll=None, time="2026:09:08 07:00:00")
    folder, reader = photo_folder(tmp_path, metas)
    photos, _excel, rows = _reopen(folder, reader)
    row = next(r for r in rows if r[4].endswith(first[2]))
    assert row[8:11] == (None, None, None)
    t = xl.image_telemetry(rows)[("A", "LE")][first[2]]
    assert (t.pitch, t.roll, t.yaw) == (0.0, 0.0, 0.0)          # como cuando el Excel traía 0
    assert not any("pitch" in w or "roll" in w or "yaw" in w for w in t.warnings)
    seqs, _omitted, _notes = planmod.build_sequences_with_excel(scan_wtg(folder), EXIFTOOL, photos.turbine, 77,
                                                                reader=reader)
    assert seqs[0].image_telemetry(first[2]).pitch == 0.0
    after = next(r for r in xl.read_rows(folder / xl.excel_name(photos.turbine)) if r[4].endswith(first[2]))
    assert after[8:11] == (None, None, None) and after[0] == "77"    # solo cambió el ID


# --- altitud: una sola referencia por cara ---------------------------------------------------------

def test_photo_without_gps_has_no_altitude(tmp_path):
    metas = tilted_face("A", "LE", n=3)
    metas[("A", "LE", "nogps.JPG")] = meta(lat=None, lon=None, alt=None, RelativeAltitude="+80.10",
                                          time="2026:09:08 08:30:00")
    folder, reader = photo_folder(tmp_path, metas)
    photos, excel, _rows = _reopen(folder, reader)
    nogps = next(s for s in photos.shots if s.path.name == "nogps.JPG")
    assert (nogps.lat, nogps.alt_m) == (None, None)
    _same_inputs(photos, excel)


def test_mixed_altitude_references_in_a_face_keep_the_majority(tmp_path):
    metas = tilted_face("A", "LE", n=3)                                     # GPSAltitude ~100 m
    metas[("A", "LE", "rel.JPG")] = meta(alt=None, RelativeAltitude="+80.10", time="2026:09:08 08:30:00")
    metas.update({("A", "TE", f"r{i}.JPG"): meta(alt=None, RelativeAltitude=50.0 + i, lat=40.0 + 1e-4 * i,
                                                time=f"2026:09:08 09:0{i}:00") for i in range(3)})
    folder, reader = photo_folder(tmp_path, metas)
    photos, excel, _rows = _reopen(folder, reader)
    rel = next(s for s in photos.shots if s.path.name == "rel.JPG")
    assert rel.alt_m is None and rel.lat == 40.0
    assert [s.alt_m for s in photos.face("A", "TE")] == [50.0, 51.0, 52.0]     # todas relativas: se quedan
    warn = [w for w in photos.warnings if "altitud" in w and "referencia" in w]
    assert len(warn) == 1 and warn[0].startswith("1 foto(s)") and "rel.JPG" in warn[0]
    _same_inputs(photos, excel)
