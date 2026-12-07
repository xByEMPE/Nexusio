"""Hermes: classify_error, telemetría y plan (módulos puros)."""
import json
import socket
from pathlib import Path

import pytest
import requests

from nexus_desktop.domain.wtg_folder import WtgFolder
from nexus_desktop.hermes import plan as pl
from nexus_desktop.hermes import telemetry as tel
from nexus_desktop.hermes.errors import Context, Kind, classify_error, classify_exception

CTX = Context(496, "A14", "B", "LeadingEdge", "DJI_0001.JPG")
FIX = Path(__file__).parent / "fixtures"


@pytest.mark.parametrize("op,status,body,kind,scope", [
    ("auth", 400, '{"error":"invalid_grant"}', Kind.AUTH_INVALID, "run"),
    ("auth", 503, "", Kind.SERVER, "run"),
    ("sequence", 401, "", Kind.AUTH_EXPIRED, "run"),
    ("image", 502, "Bad gateway", Kind.SERVER, "image"),
    ("sequence", 429, "", Kind.SERVER, "image"),
    ("sequence", 403, "Inspection is closed for upload", Kind.INSPECTION_CLOSED, "run"),
    ("sequence", 403, "La inspección está cerrada", Kind.INSPECTION_CLOSED, "run"),
    ("sequence", 403, "Inspection belongs to another supplier", Kind.INSPECTION_OTHER_SUPPLIER, "run"),
    ("sequence", 403, "", Kind.FORBIDDEN, "run"),
    ("sequence", 404, "Turbine 'A14' not found", Kind.TURBINE_NOT_FOUND, "run"),
    ("sequence", 404, '{"detail":"No existe la turbina A14"}', Kind.TURBINE_NOT_FOUND, "run"),
    ("sequence", 422, "", Kind.REQUEST_REJECTED, "sequence"),  # ambiguo: no afirma «turbina inexistente»
    ("sequence", 400, '{"errors":{"gpsLatitude":["must be a number"]}}', Kind.REQUEST_REJECTED, "sequence"),
    ("sequence", 422, "Turbine name is required", Kind.REQUEST_REJECTED, "sequence"),
    ("sequence", 404, "", Kind.REQUEST_REJECTED, "sequence"),
    ("complete", 404, "", Kind.REQUEST_REJECTED, "run"),
    ("complete", 404, "Turbine A14 not found", Kind.TURBINE_NOT_FOUND, "run"),
    ("sequence", 404, "Inspection 496 does not exist", Kind.INSPECTION_NOT_FOUND, "run"),
    ("sequence", 404, "Inspección inexistente", Kind.INSPECTION_NOT_FOUND, "run"),
    ("sequence", 404, "Blade with position B not found", Kind.BLADE_NOT_FOUND, "sequence"),
    ("image", 404, "Sequence does not exist", Kind.SEQUENCE_NOT_FOUND, "sequence"),
    ("image", 404, "", Kind.SEQUENCE_NOT_FOUND, "sequence"),
    ("image", 400, "Exif data must contain FNumber", Kind.EXIF_INCOMPLETE, "image"),
    ("image", 422, "Falta Date y FocalLengthIn35mmFormat en el EXIF", Kind.EXIF_INCOMPLETE, "image"),
    ("image", 400, "Validation failed", Kind.REJECTED, "image"),  # «validation» no es «date»
    ("sequence", 418, "", Kind.REJECTED, "image"),
])
def test_classify_error_table(op, status, body, kind, scope):
    info = classify_error(op, status, body, CTX)
    assert info.kind is kind and info.scope == scope
    assert info.retryable == (kind is Kind.SERVER)


def test_turbine_message_is_explicit_and_exif_names_image():
    msg = classify_error("sequence", 404, "turbine not found", CTX).message
    assert msg.startswith('La turbina "A14" no existe en la inspección 496 según Hermes (HTTP 404)')
    assert "mayúsculas, ceros, guiones" in msg
    exif = classify_error("image", 400, "missing FNumber", CTX)
    assert "DJI_0001.JPG" in exif.message and exif.missing_exif == ("FNumber",)


def test_401_and_403_ask_for_token_refresh():
    assert classify_error("sequence", 401, "", CTX).refresh_token
    assert classify_error("sequence", 403, "", CTX).refresh_token


def test_classify_exception():
    assert classify_exception(requests.exceptions.ConnectTimeout()).kind is Kind.NETWORK_TIMEOUT
    assert classify_exception(requests.exceptions.ReadTimeout()).retryable
    ssl_info = classify_exception(requests.exceptions.SSLError("bad cert"))
    assert ssl_info.kind is Kind.NETWORK_SSL and not ssl_info.retryable
    dns = classify_exception(requests.exceptions.ConnectionError("getaddrinfo failed"))
    assert dns.kind is Kind.NETWORK_DNS and dns.retryable
    assert classify_exception(socket.gaierror(11001, "x")).kind is Kind.NETWORK_DNS
    assert classify_exception(requests.exceptions.ConnectionError("reset")).kind is Kind.NETWORK
    assert classify_exception(ValueError("x")).kind is Kind.UNKNOWN


# --- telemetría ---

def good_meta(**over):
    meta = {"GPSLatitude": 10.5, "GPSLongitude": -80.25, "GPSAltitude": 123.4, "GimbalPitchDegree": "+2.5",
            "GimbalRollDegree": -170, "GimbalYawDegree": "-90", "LRFTargetDistance": 4.2, "LRFStatus": "Normal",
            "DateTimeOriginal": "2026:01:09 09:32:08", "FNumber": 3.2, "FocalLengthIn35mmFormat": 24}
    meta.update(over)
    return meta


def test_telemetry_normalizes_angles_and_has_no_errors():
    t = tel.from_exif(good_meta())
    assert (t.lat, t.lon, t.alt) == (10.5, -80.25, 123.4)
    assert t.pitch == 2.5 and t.roll == -170.0 and t.yaw == 270.0
    assert t.distance_ok and not t.errors and not t.warnings


def test_telemetry_gps_zero_or_missing_is_error_and_empty_meta():
    assert tel.from_exif(good_meta(GPSLatitude=0, GPSLongitude=0)).errors
    assert tel.from_exif(good_meta(GPSLatitude=95)).errors
    assert tel.from_exif(None).errors


@pytest.mark.parametrize("dist", [0, None, 7.01, 12])
def test_distance_invalid_is_not_invented(dist):
    t = tel.from_exif(good_meta(LRFTargetDistance=dist))
    assert not t.distance_ok and t.distance_raw == dist
    assert any("no válida" in w for w in t.warnings)


@pytest.mark.parametrize("dist", [0.5, 3.1, 3.9, 4, 6.9, 7])
def test_real_distance_up_to_7m_is_kept(dist):
    t = tel.from_exif(good_meta(LRFTargetDistance=dist))
    assert t.distance_ok and t.distance_raw == dist and not t.warnings


def test_missing_hermes_exif_fields_warn():
    t = tel.from_exif(good_meta(FNumber=None, FocalLengthIn35mmFormat=0))
    assert any("FNumber" in w and "FocalLengthIn35mmFormat" in w for w in t.warnings)


def test_fixture_wide_has_invalid_gps():
    meta = json.loads((FIX / "m4e_wide_exif.json").read_text(encoding="utf-8"))
    t = tel.from_exif(meta)
    assert t.errors and t.yaw == pytest.approx(135.7) and t.distance_raw == 3.408 and t.distance_ok


# --- plan ---

def test_inspection_id_validation():
    assert pl.parse_inspection_id(" 496 ") == 496
    for bad in ("", "0", "-3", "4.5", "abc", "١٢"):
        with pytest.raises(ValueError):
            pl.parse_inspection_id(bad)


def test_turbine_validation_and_suggestion():
    assert pl.validate_turbine_name("A14_x-1") == "A14_x-1"
    for bad in ("", "A 14", "A/14", "A14?x", "ñu", "a" * 65, "../x"):
        with pytest.raises(ValueError):
            pl.validate_turbine_name(bad)
    assert pl.suggest_turbine_name("WTG 25 (nuevo)") == "WTG-25-nuevo"


def test_parse_distance():
    assert pl.parse_distance("4,5") == 4.5 and pl.parse_distance("3.1") == 3.1 and pl.parse_distance("7") == 7.0
    for bad in ("x", "0", "-1", "7.01"):
        with pytest.raises(ValueError):
            pl.parse_distance(bad)


def make_wtg(tmp_path, faces=(("A", "LE"), ("A", "TE"))):
    blades = {}
    for b, f in faces:
        d = tmp_path / b / f
        d.mkdir(parents=True, exist_ok=True)
        files = [d / f"{b}{f}{i}.jpg" for i in range(3)]
        for p in files:
            p.write_bytes(b"x")
        blades.setdefault(b, {})[f] = files
    return WtgFolder(tmp_path, blades, None, [f"{b}/{f}" for b in "ABC" for f in ("LE", "TE", "PS", "SS")
                                               if (b, f) not in faces])


def test_build_plan_reads_every_image_and_blocks_bad_distance(tmp_path):
    wtg = make_wtg(tmp_path)
    calls = []

    def reader(paths, exiftool):
        calls.append(list(paths))
        return {p: good_meta(LRFTargetDistance=12) if p.name.startswith("ATE") else good_meta() for p in paths}

    seqs, omitted = pl.build_sequences(wtg, Path("exiftool"), reader)
    assert len(calls) == 1 and {"ALE0.jpg", "ATE0.jpg"} <= {p.name for p in calls[0]}
    assert len(omitted) == 10
    ok, bad = seqs
    body = ok.payload()
    assert not ok.blocked and body["bladeSide"] == "LeadingEdge" and body["sequenceDirection"] == "RootToTip"
    assert body["images"][0]["imageFileName"] == "ALE0.jpg" and body["images"][0]["order"] == 1
    assert body["images"][0]["droneStandardModel"]["measuredDistanceToBlade"] == 4.2
    assert bad.blocked and "Corrígela" in bad.block_reason()
    with pytest.raises(ValueError):
        bad.payload()
    bad.distance_override = pl.parse_distance("4.1")
    assert not bad.blocked and bad.effective_distance() == (4.1, "manual")
    bad.distance_override = None
    bad.substitute_default = True
    assert bad.effective_distance() == (4.5, "sustituida") and not bad.blocked
    assert set(ok.payload()["images"][0]["droneStandardModel"]) == {"measuredDistanceToBlade", "gpsLatitude", "gpsLongitude", "gpsAltitude",
                                 "pitch", "roll", "yaw"}


def test_validation_problem_is_reported_as_bad_data_not_missing_blade():
    body = ('{"title":"One or more validation errors occurred.","status":400,'
            '"errors":{"Images":["The Images field is required."],"BladeSide":["The field BladeSide is invalid."]}}')
    info = classify_error("sequence", 400, body, CTX, probe=True)
    assert "no existe" not in info.message and "Images" in info.message and info.scope == "run"


def test_ambiguous_rejection_does_not_claim_turbine_missing_and_probe_aborts():
    info = classify_error("sequence", 422, "", CTX)
    assert "no existe" not in info.message
    assert "nombre de la turbina, el ID de inspección o los datos enviados" in info.message and info.scope == "sequence"
    probe = classify_error("sequence", 422, "", CTX, probe=True)
    assert probe.kind is Kind.REQUEST_REJECTED and probe.scope == "run"
    explicit = classify_error("sequence", 404, "Turbine 'A14' not found", CTX)
    assert explicit.kind is Kind.TURBINE_NOT_FOUND and "no existe" in explicit.message


def test_pitch_roll_clipping_is_warned():
    t = tel.from_exif(good_meta(GimbalPitchDegree=200, GimbalRollDegree=-181))
    assert t.pitch == 180.0 and t.roll == -180.0
    assert any("pitch" in w and "recortado" in w for w in t.warnings)
    assert any("roll" in w and "recortado" in w for w in t.warnings)
    assert not tel.from_exif(good_meta()).warnings
