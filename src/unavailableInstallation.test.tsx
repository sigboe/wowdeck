/**
 * Unavailable installation (GLOSSARY): one whose folder can't be reached
 * right now, such as one on an SD card that's out. The pickers grey it with
 * its status and keep it choosable; My Addons explains it instead of
 * showing a list, and never asks for that list.
 */

import { describe, expect, mock, test } from "bun:test";
import type { DropdownItemProps } from "@decky/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { fakeDeckyUi } from "./testing/fakeDeckyUi";
import type { Installation, InstallationAvailability } from "./types";
import { createAddonSession, unavailableActive } from "./addonSession";
import { connectEngine } from "./engineLink";
import { createFakeEngine } from "./testSupport/fakeEngine";
import { STEAM, statusTagStyle } from "./steamTheme";

mock.module("@decky/api", () => ({ toaster: { toast: () => {} } }));

let dropdownProps: DropdownItemProps;
mock.module("@decky/ui", () => ({
  ...fakeDeckyUi,
  DropdownItem: (props: DropdownItemProps) => {
    dropdownProps = props;
    return fakeDeckyUi.DropdownItem(props as Parameters<typeof fakeDeckyUi.DropdownItem>[0]);
  },
}));
mock.module("./session", () => ({
  activeInstallationId: () => "",
  addonSession: { subscribe: () => () => {}, get: () => ({}) },
}));

const { InstallationSelect } = await import("./components/InstallationSelect");
const { UnavailableNotice } = await import("./components/UnavailableNotice");
const { InstallationDetailsModal } = await import("./components/InstallationDetailsModal");

/** Retail (active) and Classic, each with the availability given. */
function session(
  retail: InstallationAvailability,
  classic: InstallationAvailability = "available",
) {
  const installations = [
    { id: "i1", displayName: "Retail", selected: true, hidden: false, availability: retail },
    { id: "i2", displayName: "Classic", selected: false, hidden: false, availability: classic },
  ] as Installation[];
  const fake = createFakeEngine({
    "installations.list": () => ({ installations }),
    "installations.select": ({ installationId }) => ({
      installation: installations.find((i) => i.id === installationId)!,
    }),
    "installations.recoveryStatus": { installations: [], stateFile: { status: "readable" } },
    "addons.list": { addons: [] },
  });
  connectEngine(fake);
  const addonSession = createAddonSession({
    rpc: fake.rpc,
    toast: () => {},
    toastError: () => {},
    autoUpdateOn: () => false,
  });
  return { fake, addonSession, installations };
}

describe("installation picker", () => {
  test("greys an installation that's not inserted and keeps it choosable", async () => {
    const { addonSession } = session("available", "notInserted");
    await addonSession.reloadAll();
    renderToStaticMarkup(<InstallationSelect session={addonSession} showHidden />);
    expect(dropdownProps.disabled).toBe(false);
    const [retail, classic] = dropdownProps.rgOptions.map((o) =>
      renderToStaticMarkup(<>{o.label}</>),
    );
    expect(retail).toBe("Retail");
    expect(classic).toContain("Classic");
    expect(classic).toContain(`color:${STEAM.textDisabled}`);
    expect(classic).toContain(`>Not inserted</span>`);
  });

  test("styles its tag inline: the open menu is drawn without our stylesheet", async () => {
    const { addonSession } = session("available", "notInserted");
    await addonSession.reloadAll();
    renderToStaticMarkup(<InstallationSelect session={addonSession} />);
    const classic = renderToStaticMarkup(<>{dropdownProps.rgOptions[1]!.label}</>);
    const tag = renderToStaticMarkup(<span style={statusTagStyle}>Not inserted</span>);
    expect(classic).toBe(`<span style="color:${STEAM.textDisabled}">Classic</span>${tag}`);
  });

  test("an unreachable folder outside removable drives reads as unavailable", async () => {
    const { addonSession } = session("available", "unavailable");
    await addonSession.reloadAll();
    renderToStaticMarkup(<InstallationSelect session={addonSession} />);
    const classic = renderToStaticMarkup(<>{dropdownProps.rgOptions[1]!.label}</>);
    expect(classic).toContain(`>Unavailable</span>`);
  });
});

describe("My Addons", () => {
  test("an unavailable active installation shows no list and never asks for one", async () => {
    const { fake, addonSession } = session("notInserted");
    await addonSession.reloadAll();
    expect(fake.paramsOf("addons.list")).toEqual([]);
    expect(addonSession.get().addons).toEqual([]);
    expect(unavailableActive(addonSession.get())?.id).toBe("i1");
  });

  test("an available active installation reads its list as before", async () => {
    const { fake, addonSession } = session("available", "notInserted");
    await addonSession.reloadAll();
    expect(fake.paramsOf("addons.list")).toEqual([{ installationId: "i1" }]);
    expect(unavailableActive(addonSession.get())).toBeNull();
  });

  test("switching to an installation that's out asks for no list", async () => {
    const { fake, addonSession } = session("available", "notInserted");
    await addonSession.reloadAll();
    await addonSession.selectInstallation("i2");
    expect(fake.paramsOf("addons.list")).toEqual([{ installationId: "i1" }]);
    expect(unavailableActive(addonSession.get())?.id).toBe("i2");
  });

  test("the card comes back on the next list", async () => {
    const { fake, addonSession, installations } = session("notInserted");
    await addonSession.reloadAll();
    installations[0]!.availability = "available";
    await addonSession.reloadAll();
    expect(fake.paramsOf("addons.list")).toEqual([{ installationId: "i1" }]);
    expect(unavailableActive(addonSession.get())).toBeNull();
  });

  test("Refresh on an installation that's out checks the folder again, not its addons", async () => {
    const { fake, addonSession } = session("notInserted");
    await addonSession.reloadAll();
    const listsBefore = fake.paramsOf("installations.list").length;
    expect(await addonSession.refreshFromProviders()).toBe("unavailable");
    expect(fake.paramsOf("installations.list").length).toBe(listsBefore + 1);
    expect(fake.paramsOf("addons.refresh")).toEqual([]);
    expect(fake.paramsOf("addons.list")).toEqual([]);
  });

  test("the message asks for the card, or says the folder can't be reached", () => {
    const notInserted = renderToStaticMarkup(
      <UnavailableNotice
        restoreRows={false}
        view="qam.installed"
        installation={{ displayName: "Retail", availability: "notInserted" } as Installation}
        onCheckAgain={() => {}}
      />,
    );
    expect(notInserted).toContain("Insert the card that holds this WoW");
    // A one-line description: no final period (docs/ui/feedback.md C03).
    expect(notInserted).toContain("Its addons and settings are kept until the card is back</span>");
    const unavailable = renderToStaticMarkup(
      <UnavailableNotice
        restoreRows={false}
        view="qam.installed"
        installation={{ displayName: "Retail", availability: "unavailable" } as Installation}
        onCheckAgain={() => {}}
      />,
    );
    expect(unavailable).toContain("Can&#x27;t reach this WoW&#x27;s folder");
    expect(unavailable).toContain(
      "Its addons and settings are kept until the folder is back</span>",
    );
  });
});

describe("installation details", () => {
  const render = (availability: InstallationAvailability) =>
    renderToStaticMarkup(
      <InstallationDetailsModal
        installation={
          {
            id: "i1",
            displayName: "Retail",
            path: "/run/media/deck/card/World of Warcraft/_retail_",
            version: null,
            availability,
          } as Installation
        }
        counts={{ installed: 0, managed: 0 }}
        actions={{
          onUpdate: async () => ({}) as Installation,
          onRescan: () => {},
          onRemove: () => {},
        }}
      />,
    );

  test("an installation that's out can't be rescanned but can still be removed", () => {
    const html = render("notInserted");
    expect(html.match(/data-disabled="true"/g)).toHaveLength(1);
    expect(html).toContain("Not available until the card is back");
    expect(html).toContain("Your game and addon files won&#x27;t be deleted");
  });

  test("an installation that's out doesn't claim it has no addons", () => {
    const html = render("notInserted");
    expect(html).not.toContain("None installed");
    expect(html.match(/Not available until the card is back/g)).toHaveLength(2);
  });

  test("an available one keeps both", () => {
    expect(render("available")).not.toContain("data-disabled");
  });
});
