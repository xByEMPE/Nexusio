import { describe, expect, it } from "vitest";
import { assignableUsers, assignedPersonLabel, isClientFlyer, withoutViewers } from "./assignable";

const p = (email: string) => ({ id: email.slice(0, 1), email, full_name: null });

describe("assignableUsers", () => {
  it("une personal y pilotos, ordena por correo y quita a los ya asignados", () => {
    const out = assignableUsers([p("b@x")], [p("a@x"), p("c@x")], new Set(["c"]));
    expect(out).toEqual([
      { ...p("a@x"), kind: "client_pilot" },
      { ...p("b@x"), kind: "staff" },
    ]);
  });
});

describe("assignableUsers: Gerente que vuela", () => {
  it("el piloto marcado como Gerente queda con kind client_manager", () => {
    const out = assignableUsers([], [{ ...p("g@x"), is_manager: true }, { ...p("a@x"), is_manager: false }], new Set());
    expect(out).toEqual([
      { ...p("a@x"), kind: "client_pilot" },
      { ...p("g@x"), kind: "client_manager" },
    ]);
  });
});

describe("isClientFlyer", () => {
  it("vuela el piloto y el Gerente con «También vuela»; no el Gerente sin la marca ni el Lector", () => {
    expect(isClientFlyer({ role: "client_pilot", flies: false })).toBe(true);
    expect(isClientFlyer({ role: "client_manager", flies: true })).toBe(true);
    expect(isClientFlyer({ role: "client_manager", flies: false })).toBe(false);
    expect(isClientFlyer({ role: "client_viewer", flies: false })).toBe(false);
  });
});

describe("withoutViewers", () => {
  it("quita las filas de los Lectores y deja personal y pilotos", () => {
    const assigned = [{ user_id: "staff" }, { user_id: "lector" }, { user_id: "piloto" }];
    expect(withoutViewers(assigned, ["lector"])).toEqual([{ user_id: "staff" }, { user_id: "piloto" }]);
  });

  it("sin Lectores devuelve la lista tal cual", () => {
    const assigned = [{ user_id: "staff" }];
    expect(withoutViewers(assigned, [])).toEqual(assigned);
  });
});

describe("assignedPersonLabel", () => {
  it("Gerente, piloto y personal de plataforma", () => {
    expect(assignedPersonLabel(null, "client_manager")).toBe("manager");
    expect(assignedPersonLabel(null, "client_pilot")).toBe("pilot");
    expect(assignedPersonLabel(null, null)).toBe("pilot");
    expect(assignedPersonLabel("technician", null)).toBe("platform");
    expect(assignedPersonLabel("technician", "client_manager")).toBe("platform");
  });
});
