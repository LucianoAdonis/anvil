import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FromData, fromData } from "./fromData";
import { setLang } from "./i18n";

describe("texts from the Rust side", () => {
  beforeEach(() => setLang("es"));
  afterEach(() => setLang("en"));

  it("fills the sentences it knows, one or several, with the names in them", () => {
    expect(fromData("Strata is not running.")).toBe("Strata no está en marcha.");
    expect(fromData("llama.cpp runs as a background service with no window. llama.cpp is serving local-coder at http://127.0.0.1:8080."))
      .toBe("llama.cpp funciona como un servicio en segundo plano, sin ventana. llama.cpp tiene cargado local-coder en http://127.0.0.1:8080.");
  });
  it("translates a name that is a text of its own", () => {
    expect(fromData("32 GB matches the 32 GB GPU tier.")).toBe("32 GB corresponde al nivel GPU de 32 GB.");
  });
  it("leaves the rest in English, marked as English", () => {
    render(<FromData text="A rounded figure from the guide." />);
    expect(screen.getByText("A rounded figure from the guide.")).toHaveAttribute("lang", "en");
  });
  it("changes nothing in English", async () => {
    await setLang("en");
    render(<p><FromData text="Strata is not running." /></p>);
    expect(screen.getByText("Strata is not running.").tagName).toBe("P");
  });
});
