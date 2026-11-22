import { describe, expect, it } from "vitest";
import { pushToast, type Toast } from "./useToasts";

const t = (id: string, key?: string): Toast => ({ id, kind: "fill", title: id, body: "", key });

describe("pushToast", () => {
  it("stacks toasts and keeps the newest five", () => {
    let list: Toast[] = [];
    for (const id of ["a", "b", "c", "d", "e", "f"]) list = pushToast(list, t(id));
    expect(list.map((x) => x.id)).toEqual(["b", "c", "d", "e", "f"]);
  });

  it("replaces an earlier toast with the same key", () => {
    const list = pushToast(pushToast(pushToast([], t("a", "undo")), t("b")), t("c", "undo"));
    expect(list.map((x) => x.id)).toEqual(["b", "c"]);
  });
});
