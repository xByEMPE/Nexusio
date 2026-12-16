"""Origen «carpeta con Excel» de Single Stop."""
import pytest

from nexus_desktop.hermes.excel import SIDE_NAMES, write_workbook
from nexus_desktop.singlestop.excel_source import SourceError, find_excel, load_excel_folder
from nexus_desktop.singlestop.model import DIST_MEASURED, SOURCE_EXCEL

JPG = b"\xff\xd8\xff\xd9"


def row(blade, face, name, lat=40.0, lon=-3.0, alt=100.0, pitch=-2.8, yaw=148.6, dist=9.521, turbine="T01",
        roll=0.0):
    rel = f"T01/{blade}/{SIDE_NAMES[face]}/{name}"
    return ("", turbine, blade, SIDE_NAMES[face], rel, lat, lon, alt, pitch, roll, yaw,
            "RootToTip" if face in ("LE", "TE") else "TipToRoot", dist)


def make_folder(tmp_path, rows, files=None, excel="T01 (1).xlsx"):
    """Crea JPG vacíos (uno por fila salvo que se den `files`) y el Excel."""
    folder = tmp_path / "T01"
    folder.mkdir()
    (folder / "id.jpg").write_bytes(JPG)  # foto de identificación (suelta en la raíz)
    names = files if files is not None else [(r[2], r[3], r[4].rsplit("/", 1)[-1]) for r in rows]
    for blade, side, name in names:
        d = folder / blade / side
        d.mkdir(parents=True, exist_ok=True)
        (d / name).write_bytes(JPG)
    if excel:
        write_workbook(folder / excel, rows)
    return folder


def test_matches_by_file_name_ignoring_prefix_and_orders_numerically(tmp_path):
    rows = [row("A", "LE", f"T01_A_LeadingEdge_01_image{n}wp{n + 2}.jpg",
                pitch=-2.8 if n == 2 else -1.0, yaw=148.6 if n == 2 else 150.0,
                dist=9.521 if n == 2 else 8.0) for n in (10, 2, 9)]
    folder = make_folder(tmp_path, rows)
    insp = load_excel_folder(folder)
    assert [s.path.name for s in insp.face("A", "LE")] == [
        "T01_A_LeadingEdge_01_image2wp4.jpg", "T01_A_LeadingEdge_01_image9wp11.jpg",
        "T01_A_LeadingEdge_01_image10wp12.jpg"]
    s = insp.face("A", "LE")[0]
    assert (s.yaw_deg, s.pitch_deg, s.distance_m, s.distance_kind) == (148.6, -2.8, 9.521, DIST_MEASURED)
    assert (s.lat, s.lon, s.alt_m) == (40.0, -3.0, 100.0)
    assert s.root_m is None and insp.blade_length_m is None
    assert insp.source == SOURCE_EXCEL and insp.turbine == "T01"
    assert len(insp.shots) == 3  # la foto de identificación no es un Shot


def test_roll_comes_from_its_column(tmp_path):
    rows = [row("A", "LE", f"a_image{n}.jpg", roll=r) for n, r in ((1, 2.5), (2, -1.25), (3, None))]
    insp = load_excel_folder(make_folder(tmp_path, rows))
    assert [s.roll_deg for s in insp.face("A", "LE")] == [2.5, -1.25, None]


def test_photo_without_row_and_row_without_photo_are_warned(tmp_path):
    rows = [row("A", "LE", "x_image1wp1.jpg"), row("A", "LE", "x_image2wp2.jpg"),
            row("A", "LE", "fantasma_image3.jpg")]
    files = [("A", "LeadingEdge", "x_image1wp1.jpg"), ("A", "LeadingEdge", "x_image2wp2.jpg"),
             ("A", "LeadingEdge", "huerfana_image4.jpg")]
    folder = make_folder(tmp_path, rows, files=files)
    insp = load_excel_folder(folder)
    assert len(insp.shots) == 2
    assert len(insp.warnings) == 2
    assert any("huerfana_image4.jpg" in w for w in insp.warnings)
    assert any("fantasma_image3.jpg" in w for w in insp.warnings)


def test_no_excel_is_an_error(tmp_path):
    folder = make_folder(tmp_path, [row("A", "LE", "a_image1.jpg")], excel=None)
    assert find_excel(folder) is None
    with pytest.raises(SourceError):
        load_excel_folder(folder)


def test_two_excels_is_an_error(tmp_path):
    rows = [row("A", "LE", "a_image1.jpg")]
    folder = make_folder(tmp_path, rows, excel="uno.xlsx")
    write_workbook(folder / "dos.xlsx", rows)
    with pytest.raises(SourceError) as e:
        load_excel_folder(folder)
    assert "uno.xlsx" in str(e.value) and "dos.xlsx" in str(e.value)


def _vertical(blade, n=4):
    return [row(blade, "LE", f"{blade}_image{i + 1}.jpg", alt=100.0 + 10 * i) for i in range(n)]


def _tilted(blade, n=4):
    return [row(blade, "LE", f"{blade}_image{i + 1}.jpg", lat=40.0 + 0.0001 * i, alt=100.0 + 0.5 * i)
            for i in range(n)]


def test_standard_folder_is_rejected(tmp_path):
    rows = _vertical("A") + _vertical("B") + _vertical("C")
    folder = make_folder(tmp_path, rows)
    with pytest.raises(SourceError, match="Standard"):
        load_excel_folder(folder)


def test_single_stop_folder_with_two_tilted_blades_is_accepted(tmp_path):
    rows = _tilted("A") + _vertical("B") + _tilted("C")
    folder = make_folder(tmp_path, rows)
    insp = load_excel_folder(folder)
    assert len(insp.shots) == 12


def test_blade_without_a_three_photo_face_does_not_reject(tmp_path):
    rows = _vertical("A") + _vertical("B") + _vertical("C", n=2)
    folder = make_folder(tmp_path, rows)
    assert len(load_excel_folder(folder).shots) == 10


def test_non_finite_cells_are_missing_values(tmp_path):
    rows = [row("A", "LE", "a_image1.jpg", yaw="nan", pitch="inf", dist="-inf", lat=float("nan")),
            row("A", "LE", "a_image2.jpg", yaw="NaN", roll=" nan "),
            row("A", "LE", "a_image3.jpg", yaw=150.0)]
    insp = load_excel_folder(make_folder(tmp_path, rows))
    first, second, third = insp.face("A", "LE")
    assert (first.yaw_deg, first.pitch_deg, first.distance_m, first.distance_kind, first.lat) == \
        (None, None, None, None, None)
    assert (second.yaw_deg, second.roll_deg) == (None, None)
    assert third.yaw_deg == 150.0
