import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import {
  formatGreetingName,
  listLocales,
  PortalI18nProvider,
  usePortalI18n,
} from "./i18n";

function Probe() {
  const { locale, meta, t, tPlural, tRich, translateApiError, translateValidatorHint } = usePortalI18n();
  return (
    <div>
      <span data-testid="locale">{locale}</span>
      <span data-testid="bcp47">{meta.bcp47}</span>
      <span data-testid="greeting">{t("portal.hero.greeting", { name: "Sarah" })}</span>
      <span data-testid="plural-one">{tPlural("portal.itemsCount", 1)}</span>
      <span data-testid="plural-many">{tPlural("portal.itemsCount", 3)}</span>
      <span data-testid="rich">
        {tRich("portal.otp.sentDescription", { email: <strong>a***@example.com</strong> })}
      </span>
      <span data-testid="err-api">
        {translateApiError(new ApiError("raw", 400, "OTP_INCORRECT"), "portal.saveFailed")}
      </span>
      <span data-testid="err-validator">
        {translateApiError(
          new ApiError("raw", 400, "validator.euVat.format", { country: "FI" }),
          "portal.saveFailed"
        )}
      </span>
      <span data-testid="hint">{translateValidatorHint("au_tfn_mod11", "fallback")}</span>
    </div>
  );
}

describe("client i18n helper", () => {
  it("exposes supported locales and formats greeting names safely across Latin and CJK scripts", () => {
    const codes = listLocales().map((l) => l.code);
    expect(codes).toEqual(["en", "de", "fr", "es", "nl", "zh-Hans", "fi"]);
    expect(formatGreetingName("Sarah Chen")).toBe("Sarah");
    expect(formatGreetingName("张伟")).toBe("张伟");
    expect(formatGreetingName("山田 太郎")).toBe("山田 太郎");
  });

  it("renders translations, plurals, rich nodes, structured API/validator errors, and hints", () => {
    render(
      <PortalI18nProvider locale="en">
        <Probe />
      </PortalI18nProvider>
    );
    expect(screen.getByTestId("locale")).toHaveTextContent("en");
    expect(screen.getByTestId("bcp47")).toHaveTextContent("en-AU");
    expect(document.documentElement.lang).toBe("en-AU");
    expect(document.documentElement.dir).toBe("ltr");
    expect(screen.getByTestId("greeting")).toHaveTextContent("Hi Sarah,");
    expect(screen.getByTestId("plural-one")).toHaveTextContent("1 item");
    expect(screen.getByTestId("plural-many")).toHaveTextContent("3 items");
    expect(screen.getByTestId("rich")).toHaveTextContent("We sent a 6-digit code to a***@example.com.");
    expect(screen.getByTestId("err-api")).toHaveTextContent("Incorrect 6-digit code.");
    expect(screen.getByTestId("err-validator")).toHaveTextContent("Invalid FI VAT format");
    expect(screen.getByTestId("hint")).toHaveTextContent("8 or 9 digits, stored masked");
  });

  it("dynamically loads non-English catalogues (de, zh-Hans) and updates document lang", async () => {
    const { rerender } = render(
      <PortalI18nProvider locale="de">
        <Probe />
      </PortalI18nProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("greeting")).toHaveTextContent("Guten Tag Sarah,");
    });
    expect(document.documentElement.lang).toBe("de-DE");
    expect(screen.getByTestId("plural-one")).toHaveTextContent("1 Punkt");
    expect(screen.getByTestId("plural-many")).toHaveTextContent("3 Punkte");
    expect(screen.getByTestId("err-api")).toHaveTextContent("Ungültiger 6-stelliger Code.");
    expect(screen.getByTestId("err-validator")).toHaveTextContent("Ungültiges FI-USt-IdNr.-Format");
    expect(screen.getByTestId("hint")).toHaveTextContent("8 oder 9 Ziffern, maskiert gespeichert");

    rerender(
      <PortalI18nProvider locale="zh-Hans">
        <Probe />
      </PortalI18nProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("greeting")).toHaveTextContent("Sarah，您好：");
    });
    expect(document.documentElement.lang).toBe("zh-Hans");
    expect(screen.getByTestId("plural-many")).toHaveTextContent("共 3 项");
    expect(screen.getByTestId("err-api")).toHaveTextContent("6 位验证码不正确。");
    expect(screen.getByTestId("hint")).toHaveTextContent("8 或 9 位数字，加密掩码保存");
  });
});
