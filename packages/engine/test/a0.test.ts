import { describe, expect, it } from "bun:test";

import { ENGINE_PACKAGE } from "../src/index";

describe("engine package initialization", () => {
  it("exposes the engine package marker", () => {
    expect(ENGINE_PACKAGE).toBe("requant-engine");
  });
});
