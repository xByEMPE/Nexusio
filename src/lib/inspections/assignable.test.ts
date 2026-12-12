import { describe, expect, it } from "vitest";
import { assignableUsers } from "./assignable";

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
