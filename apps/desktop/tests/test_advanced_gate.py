"""Compuerta de acceso avanzado: parámetros pequeños y credenciales ficticias propias."""
from nexus_desktop.advanced import gate as g
from nexus_desktop.advanced.session import AdvancedSession

EMAIL, PASSWORD = "probador@ejemplo.test", "clave-de-prueba-1"
PARAMS = g.GateParams(salt=b"salt-de-prueba", iterations=50,
                      digest=g.derive(EMAIL, PASSWORD, b"salt-de-prueba", 50))


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


def make_gate(clock=None):
    clock = clock or Clock()
    return g.Gate(PARAMS, g.AttemptLimiter(clock=clock)), clock


def test_correct_credentials():
    assert g.verify(EMAIL, PASSWORD, PARAMS)


def test_wrong_password_and_wrong_email():
    assert not g.verify(EMAIL, "otra", PARAMS)
    assert not g.verify("otro@ejemplo.test", PASSWORD, PARAMS)


def test_email_is_case_insensitive_and_trimmed():
    assert g.verify("  Probador@EJEMPLO.test \n", PASSWORD, PARAMS)


def test_password_is_case_sensitive_and_not_trimmed():
    assert not g.verify(EMAIL, PASSWORD.upper(), PARAMS)
    assert not g.verify(EMAIL, " " + PASSWORD, PARAMS)


def test_real_params_are_well_formed_and_hold_no_plaintext():
    p = g.DEFAULT_PARAMS
    assert len(p.salt) == 16 and len(p.digest) == 32 and p.iterations == 600_000
    assert not g.verify(EMAIL, PASSWORD)  # los valores de prueba no abren la compuerta real


def test_generic_message_does_not_reveal_which_field_failed():
    gate, _ = make_gate()
    a = gate.check(EMAIL, "mala")
    b = gate.check("x@y.test", PASSWORD)
    assert a.message == b.message == g.INVALID_MESSAGE and not a.ok and not b.ok


def test_lockout_after_three_failures_then_waits_and_grows():
    gate, clock = make_gate()
    for _ in range(2):
        assert gate.check(EMAIL, "mala").wait_s == 0
    third = gate.check(EMAIL, "mala")
    assert third.wait_s == 30
    blocked = gate.check(EMAIL, PASSWORD)  # ni con la clave correcta mientras dura la espera
    assert not blocked.ok and blocked.wait_s == 30
    clock.t += 31
    for _ in range(2):
        gate.check(EMAIL, "mala")
    assert gate.check(EMAIL, "mala").wait_s == 60  # espera creciente
    clock.t += 61
    assert gate.check(EMAIL, PASSWORD).ok


def test_success_resets_failures():
    gate, _ = make_gate()
    gate.check(EMAIL, "mala")
    assert gate.check(EMAIL, PASSWORD).ok
    assert gate.limiter.failures == 0


def test_session_lock_keeps_limiter():
    s = AdvancedSession()
    s.gate.limiter.record_failure()
    s.unlock()
    assert s.unlocked
    s.lock()
    assert not s.unlocked and s.gate.limiter.failures == 1
