import { expect, test } from "vitest";
import { outsideLink } from "./app-window.ts";

test("only https pages on the sites Postplant links to open in the browser", () => {
  expect(outsideLink("https://github.com/noman1000/cs2-match-bot")).toBe("https://github.com/noman1000/cs2-match-bot");
  expect(outsideLink("https://steamcommunity.com/dev/apikey")).toBe("https://steamcommunity.com/dev/apikey");
  expect(outsideLink("https://help.steampowered.com/en/wizard/HelpWithGameIssue/?appid=730&issueid=128")).toBe("https://help.steampowered.com/en/wizard/HelpWithGameIssue/?appid=730&issueid=128");
  for (const bad of ["http://github.com/x", "https://github.com.evil.example/", "https://github.com@evil.example/", "https://github.com:8443/", "file:///C:/Windows/notepad.exe", "calc.exe", "", null, 5]) expect(outsideLink(bad)).toBeNull();
});
