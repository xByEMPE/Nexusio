import { describe, expect, it } from "vitest";
import { assignableUsers, withoutViewers } from "./assignable";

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
