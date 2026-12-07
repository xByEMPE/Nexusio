"""Cliente de Hermes y subida, con un doble de `requests` (sin red)."""
import json
import threading

import pytest
import requests

from nexus_desktop.hermes import client as cl
from nexus_desktop.hermes.client import HermesApiError, HermesClient
from nexus_desktop.hermes.errors import Kind
from nexus_desktop.hermes.logsink import Scrubber, UploadLog
from nexus_desktop.hermes.plan import SequencePlan, UploadPlan
from nexus_desktop.hermes.uploader import HermesUploader, UploadState
from tests.test_hermes_core import good_meta
from nexus_desktop.hermes import telemetry as tel

PASSWORD = "Pw-super-secreto-9"
TOKEN = "TOKEN-ABCDEF-123456"


class Resp:
    def __init__(self, status=200, body="", headers=None):
        self.status_code = status
        self.content = body.encode() if isinstance(body, str) else body
        self.headers = headers or {}

    def json(self):
        return json.loads(self.content)


def token_resp(token=TOKEN, expires=82800):
    return Resp(200, json.dumps({"access_token": token, "token_type": "Bearer", "expires_in": expires}))


class FakeHttp:
    """Respuestas por (método, fragmento de URL); cada elemento puede ser Resp o excepción."""

    def __init__(self, routes):
        self.routes, self.calls = routes, []

    def request(self, method, url, **kw):
        self.calls.append((method, url, kw))
        for frag, queue in self.routes.items():
            if (url.endswith(frag[:-1]) if frag.endswith("$") else frag in url):
                item = queue.pop(0) if len(queue) > 1 else queue[0]
                if isinstance(item, BaseException):
                    raise item
                return item
        raise AssertionError(f"ruta no prevista: {url}")


def make(routes, **kw):
    routes = {"connect/token": [token_resp()], **routes}
    http = FakeHttp(routes)
    logs = []
    c = HermesClient(http=http, log=lambda lv, tx, exc=None: logs.append((lv, tx, exc)), sleep=lambda s: None,
                     scrubber=Scrubber(), **kw)
    c.login("u@hermes.test", PASSWORD)
    return c, http, logs


def test_login_success_posts_form_and_keeps_token_in_memory():
    c, http, _ = make({})
    method, url, kw = http.calls[0]
    assert url == cl.AUTH_URL and kw["timeout"] == 15
    assert kw["data"]["grant_type"] == "password" and kw["data"]["client_id"] == "data_import_api"
    assert c.logged_in


def test_login_failure_logs_full_response_without_password():
    http = FakeHttp({"connect/token": [Resp(400, '{"error":"invalid_grant","echo":"' + PASSWORD + '"}',
                                             {"Content-Type": "application/json"})]})
    logs = []
    c = HermesClient(http=http, log=lambda lv, tx, exc=None: logs.append(tx), sleep=lambda s: None)
    c.scrub.add(PASSWORD)
    with pytest.raises(HermesApiError) as err:
        c.login("u@hermes.test", PASSWORD)
    assert err.value.info.kind is Kind.AUTH_INVALID and not c.logged_in
    text = "\n".join(logs)
    assert "invalid_grant" in text and "HTTP 400" in text and PASSWORD not in text


def test_success_url_quotes_turbine_and_sends_bearer():
    c, http, _ = make({"/sequences$": [Resp(200)]})
    c.post_sequence(496, "A 14", "A", {"pitch": 1})
    method, url, kw = http.calls[-1]
    assert url == f"{cl.BASE_URL}/inspections/496/turbines/A%2014/blades/A/sequences"
    assert kw["headers"]["Authorization"] == f"Bearer {TOKEN}" and kw["json"] == {"pitch": 1}


def test_401_renews_once_and_retries():
    c, http, logs = make({"/sequences$": [Resp(401), Resp(200)], "connect/token": [token_resp(), token_resp("NUEVO-TOKEN-99")]})
    c.post_sequence(1, "A1", "A", {})
    assert sum(1 for m, u, k in http.calls if "connect/token" in u) == 2
    assert http.calls[-1][2]["headers"]["Authorization"] == "Bearer NUEVO-TOKEN-99"
    assert any("renueva" in t for _, t, _ in logs)


def test_401_twice_fails_after_single_renewal():
    c, http, _ = make({"/sequences$": [Resp(401)]})
    with pytest.raises(HermesApiError) as err:
        c.post_sequence(1, "A1", "A", {})
    assert err.value.info.kind is Kind.AUTH_EXPIRED
    assert sum(1 for m, u, k in http.calls if "connect/token" in u) == 2


def test_expired_token_is_renewed_before_request():
    now = [0.0]
    http = FakeHttp({"connect/token": [token_resp(expires=300), token_resp("SEGUNDO-TOKEN-1")], "/sequences$": [Resp(200)]})
    c = HermesClient(http=http, clock=lambda: now[0], sleep=lambda s: None)
    c.login("u@h.test", PASSWORD)
    now[0] = 250  # dentro del margen de renovación
    c.post_sequence(1, "A1", "A", {})
    assert http.calls[-1][2]["headers"]["Authorization"] == "Bearer SEGUNDO-TOKEN-1"


def test_404_turbine_is_classified_logged_fully_and_not_retried():
    body = '{"message":"Turbine A14 not found"}' + " " * 70000
    c, http, logs = make({"/sequences$": [Resp(404, body, {"X-Request-Id": "rq-1", "Content-Type": "application/json"})]})
    with pytest.raises(HermesApiError) as err:
        c.post_sequence(496, "A14", "B", {"gpsLatitude": 1.5})
    assert err.value.info.kind is Kind.TURBINE_NOT_FOUND
    assert sum(1 for m, u, k in http.calls if u.endswith("/sequences")) == 1
    text = "\n".join(t for _, t, _ in logs)
    assert 'La turbina "A14" no existe en la inspección 496' in text
    assert "X-Request-Id: rq-1" in text and '"gpsLatitude": 1.5' in text and "TRUNCADO" in text
    assert TOKEN not in text and PASSWORD not in text


def test_5xx_retries_with_backoff_then_succeeds_and_gives_up():
    sleeps = []
    c, http, _ = make({"/sequences$": [Resp(503), Resp(502), Resp(200)]})
    c._sleep_fn = sleeps.append
    c.post_sequence(1, "A1", "A", {})
    assert sleeps == [2.0, 4.0]
    c2, http2, _ = make({"/sequences$": [Resp(500)]})
    with pytest.raises(HermesApiError) as err:
        c2.post_sequence(1, "A1", "A", {})
    assert err.value.info.kind is Kind.SERVER
    assert sum(1 for m, u, k in http2.calls if u.endswith("/sequences")) == 3  # 1 + 2 reintentos


def test_timeout_retries_and_logs_exception_with_trace():
    c, http, logs = make({"/sequences$": [requests.exceptions.ReadTimeout("lento"), Resp(200)]})
    c.post_sequence(1, "A1", "A", {})
    assert any(exc is not None for _, _, exc in logs)
    c2, _, logs2 = make({"/sequences$": [requests.exceptions.ConnectionError("getaddrinfo failed")]})
    with pytest.raises(HermesApiError) as err:
        c2.post_sequence(1, "A1", "A", {})
    assert err.value.info.kind is Kind.NETWORK_DNS


def test_ssl_error_is_not_retried():
    c, http, _ = make({"/sequences$": [requests.exceptions.SSLError("cert")]})
    with pytest.raises(HermesApiError):
        c.post_sequence(1, "A1", "A", {})
    assert sum(1 for m, u, k in http.calls if u.endswith("/sequences")) == 1


def test_secrets_never_reach_the_upload_log_file(tmp_path):
    scrub = Scrubber()
    log = UploadLog(directory=tmp_path, scrubber=scrub)
    http = FakeHttp({"connect/token": [token_resp()],
                     "/sequences$": [Resp(500, f'{{"password":"{PASSWORD}","access_token":"{TOKEN}","t":"{TOKEN}"}}')]})
    c = HermesClient(http=http, log=log.add, scrubber=scrub, sleep=lambda s: None)
    c.login("u@h.test", PASSWORD)
    with pytest.raises(HermesApiError):
        c.post_sequence(1, "A1", "A", {})
    log.add("info", f"Authorization: Bearer {TOKEN} y {PASSWORD}")
    content = log.path.read_text(encoding="utf-8")
    assert TOKEN not in content and PASSWORD not in content and "[oculto]" in content
    assert TOKEN not in log.text() and PASSWORD not in log.text()


# --- uploader ---

def make_plan(tmp_path, n=3, bad_second=False):
    seqs = []
    for i, face in enumerate(("LE", "TE")):
        imgs = []
        for j in range(n):
            p = tmp_path / f"{face}{j}.jpg"
            p.write_bytes(b"jpg")
            imgs.append(p)
        meta = good_meta(LRFTargetDistance=12) if (bad_second and i == 1) else good_meta()
        seqs.append(SequencePlan("A", face, imgs, tel.from_exif(meta)))
    return UploadPlan(496, "A14", seqs)


def run_upload(c, plan, state=None, **kw):
    up = HermesUploader(c, plan, state)
    return up, up.run(**kw)


def test_complete_only_when_everything_ok(tmp_path):
    c, http, _ = make({"/sequences$": [Resp(200)], "/images/": [Resp(200)], "/complete": [Resp(200)]})
    up, rep = run_upload(c, make_plan(tmp_path))
    assert rep.all_ok and rep.completed and rep.ok_images == 6
    assert sum(1 for m, u, k in http.calls if u.endswith("/complete")) == 1


def test_not_completed_with_failed_image_and_retry_only_failed(tmp_path):
    plan = make_plan(tmp_path)
    c, http, _ = make({"/sequences$": [Resp(200)], "/images/": [Resp(200), Resp(400, "Exif FNumber"), Resp(200)],
                       "/complete": [Resp(200)]})
    state = UploadState()
    up, rep = run_upload(c, plan, state)
    assert not rep.completed and not rep.all_ok and len(rep.failed) == 1
    assert "LE1.jpg" in rep.failed[0].image and "EXIF" in rep.failed[0].reason
    assert not any(u.endswith("/complete") for m, u, k in http.calls)
    metas_before = sum(1 for m, u, k in http.calls if u.endswith("/sequences"))
    http.routes["/images/"] = [Resp(200)]
    up2, rep2 = run_upload(c, plan, state)
    assert rep2.all_ok and rep2.completed
    assert sum(1 for m, u, k in http.calls if u.endswith("/sequences")) == metas_before  # no reenvió metadatos
    assert rep2.ok_images == 1  # solo la imagen fallida


def test_blocked_and_omitted_sequences_prevent_completion(tmp_path):
    plan = make_plan(tmp_path, bad_second=True)
    c, http, _ = make({"/sequences$": [Resp(200)], "/images/": [Resp(200)], "/complete": [Resp(200)]})
    up, rep = run_upload(c, plan)
    assert rep.ok_images == 3 and not rep.completed and len(rep.skipped) == 1
    assert "bloqueada" in rep.skipped[0][1]
    plan2 = make_plan(tmp_path)
    plan2.omitted = ["A/PS"]
    _, rep2 = run_upload(c, plan2)
    assert not rep2.completed and rep2.skipped[-1][0] == "A/PS"


def test_turbine_probe_fails_fast_before_any_image(tmp_path):
    c, http, logs = make({"/sequences$": [Resp(404, "Turbine not found")], "/images/": [Resp(200)]})
    up, rep = run_upload(c, make_plan(tmp_path))
    assert rep.aborted and 'La turbina "A14"' in rep.aborted and rep.ok_images == 0
    assert not any("/images/" in u for m, u, k in http.calls)


def test_cancel_stops_cleanly_without_completing(tmp_path):
    plan = make_plan(tmp_path)
    c, http, _ = make({"/sequences$": [Resp(200)], "/images/": [Resp(200)], "/complete": [Resp(200)]})
    cancel = threading.Event()
    up = HermesUploader(c, plan, cancel=cancel, progress=lambda d, t, x: cancel.set() if d == 2 else None)
    rep = up.run()
    assert rep.cancelled and rep.ok_images == 2 and not rep.completed
    assert not any(u.endswith("/complete") for m, u, k in http.calls)


def test_consecutive_image_failures_abort(tmp_path):
    plan = make_plan(tmp_path, n=8)
    c, http, _ = make({"/sequences$": [Resp(200)], "/images/": [Resp(409, "algo raro")]})
    up, rep = run_upload(c, plan)
    assert rep.aborted and "seguidas" in rep.aborted and len(rep.failed) == 5


def test_network_down_aborts_run(tmp_path):
    c, http, _ = make({"/sequences$": [Resp(200)], "/images/": [requests.exceptions.ConnectionError("reset")]})
    up, rep = run_upload(c, make_plan(tmp_path))
    assert rep.aborted and not rep.completed


def test_distance_substitution_is_logged_with_original(tmp_path):
    plan = make_plan(tmp_path, bad_second=True)
    plan.sequences[1].substitute_default = True
    c, http, _ = make({"/sequences$": [Resp(200)], "/images/": [Resp(200)], "/complete": [Resp(200)]})
    logs = []
    up = HermesUploader(c, plan, log=lambda lv, tx, exc=None: logs.append(tx))
    rep = up.run()
    assert rep.completed
    assert any("distancia original 12.0" in t and "sustituida por 4.5" in t for t in logs)
    payloads = [k["json"] for m, u, k in http.calls if u.endswith("/sequences")]
    body = payloads[1]
    assert body["bladeSide"] == plan.sequences[1].side and body["sequenceDirection"] in ("RootToTip", "TipToRoot")
    assert [i["order"] for i in body["images"]] == list(range(1, len(plan.sequences[1].images) + 1))
    assert body["images"][0]["droneStandardModel"]["measuredDistanceToBlade"] == 4.5


@pytest.mark.parametrize("bad", [".", "..", "A/14", "A\\14", "A?x", "A\x00", "A\n14", "", "a\x7f"])
def test_client_rejects_unsafe_segments_itself(bad):
    c, http, _ = make({})
    n = len(http.calls)
    for call in (lambda: c.post_sequence(496, bad, "A", {}), lambda: c.complete_turbine(496, bad),
                 lambda: c.post_sequence(bad, "A14", "A", {}), lambda: c.post_sequence(496, "A14", bad, {})):
        with pytest.raises(HermesApiError) as err:
            call()
        assert err.value.info.kind is Kind.INVALID_INPUT
    assert len(http.calls) == n  # ni una petición salió


def test_client_rejects_unsafe_image_name(tmp_path):
    c, http, _ = make({})
    p = tmp_path / "ok.jpg"
    p.write_bytes(b"x")
    with pytest.raises(HermesApiError):
        c.upload_image(496, "A14", "A", "LeadingEdge", tmp_path / "..")  # nombre «..»
    with pytest.raises(HermesApiError):
        c.image_url(496, "A14", "A", "Lead/ing", "x.jpg")


def test_error_detail_goes_through_scrubber():
    c, http, _ = make({"/sequences$": [requests.exceptions.SSLError(f"fallo con {PASSWORD} y {TOKEN}")]})
    with pytest.raises(HermesApiError) as err:
        c.post_sequence(1, "A1", "A", {})
    assert PASSWORD not in err.value.detail and TOKEN not in err.value.detail and "[oculto]" in err.value.detail


def test_probe_ambiguous_aborts_but_later_sequence_422_only_skips_it(tmp_path):
    c, http, _ = make({"/sequences$": [Resp(422, "")], "/images/": [Resp(200)]})
    up, rep = run_upload(c, make_plan(tmp_path))
    assert rep.aborted and "puede ser el nombre de la turbina" in rep.aborted and rep.ok_images == 0
    assert not any("/images/" in u for m, u, k in http.calls)
    c2, http2, _ = make({"/sequences$": [Resp(200), Resp(422, '{"errors":{"yaw":["bad"]}}')],
                         "/images/": [Resp(200)], "/complete": [Resp(200)]})
    up2, rep2 = run_upload(c2, make_plan(tmp_path))
    assert rep2.aborted is None and rep2.ok_images == 3 and not rep2.completed
    assert len(rep2.failed) == 1 and rep2.failed[0].image is None and "Pala A · TE" in rep2.failed[0].sequence


def test_new_uploader_replaces_a_cancelled_event_on_the_client(tmp_path):
    c, http, _ = make({"/sequences$": [Resp(200)], "/images/": [Resp(200)], "/complete": [Resp(200)]})
    old = threading.Event()
    old.set()
    c.cancel = old
    up = HermesUploader(c, make_plan(tmp_path), cancel=threading.Event())
    assert c.cancel is up.cancel and not c.cancel.is_set()
    up.complete(note="2 imágenes sin subir")
    assert any(u.endswith("/complete") for m, u, k in http.calls)


def test_telemetry_warnings_are_logged_when_sending(tmp_path):
    plan = make_plan(tmp_path)
    plan.sequences[0].telemetry = tel.from_exif(good_meta(GimbalPitchDegree=190))
    c, http, _ = make({"/sequences$": [Resp(200)], "/images/": [Resp(200)], "/complete": [Resp(200)]})
    logs = []
    HermesUploader(c, plan, log=lambda lv, tx, exc=None: logs.append((lv, tx))).run()
    assert any(lv == "warning" and "recortado" in tx for lv, tx in logs)


def test_image_is_sent_as_raw_jpg_body(tmp_path):
    image = tmp_path / "DJI_1.JPG"
    image.write_bytes(bytes([0xFF, 0xD8, 0xFF]) + b"-jpg")
    c, http, _ = make({"/images/": [Resp(200)]})
    seen = {}
    original = http.request

    def spy(method, url, **kw):
        if "data" in kw and hasattr(kw["data"], "read"):
            seen["body"] = kw["data"].read()
        return original(method, url, **kw)

    http.request = spy
    c.upload_image(496, "45", "A", "LeadingEdge", image)
    kw = http.calls[-1][2]
    assert seen["body"] == bytes([0xFF, 0xD8, 0xFF]) + b"-jpg" and "files" not in kw
    assert kw["headers"]["Content-Type"] == "image/jpeg"
