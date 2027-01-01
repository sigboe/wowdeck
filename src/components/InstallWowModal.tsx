import {
  DialogBody,
  DialogButton,
  DialogButtonPrimary,
  DialogControlsSection,
  DialogControlsSectionHeader,
  DialogFooter,
  DialogHeader,
  Field,
  Focusable,
  ModalRoot,
  Navigation,
  showModal,
  Spinner,
} from "@decky/ui";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { refusalText, type InstallRunView } from "../installRun";
import { FaCheck } from "react-icons/fa";
import {
  START_UNREACHABLE_CODE,
  type ArtworkSlot,
  type ExistingBattleNet,
  type ShortcutBranding,
  type WowFolderChoice,
} from "../../backend/src/api/contracts";
import { brandingChoices } from "../../backend/src/wow/install/Brandings";
import { localeName } from "../blizzardLocale";
import { handoffText, type HandoffText } from "../installDownloadView";
import { registerFocusElement, rememberFocus, requestFocus } from "../focusMemory";
import { usePageFocus, type PageFocus, type PageStop } from "../pageFocus";
import {
  brandingKey,
  previewKey,
  installWow as defaultWizard,
  MACHINE_KEY,
  type InstallWowStore,
  type Room,
  type WizardStep,
} from "../installWow";
import { INSTALL_WOW_ROW } from "../qamState";
import { wowdeckSharedStyleCss } from "../sharedStyles";
import { STEAM, STEAM_FONT, descriptionStyle } from "../steamTheme";
import { formatBytes } from "../text";
import { useResource } from "../useResource";
import { openFolderPicker } from "./addWowFolderUi";
import { SETUP_STEPS, StepRows } from "./StepRows";
import { FactLine } from "./FactLine";
import { RowGlyph } from "./RowGlyph";
import { ScrollBuffer } from "./ScrollBuffer";
import { Warning } from "./Warning";

/** The client rows' focus memory: B from the next page lands on the chosen client (S21). */
export const CLIENT_ROWS = "installWow.client";

const counterStyle = { color: STEAM.textMuted, fontSize: STEAM_FONT.body, fontWeight: "normal" };
const checkStyle = { width: "16px", color: STEAM.positive };
const greyStyle = { color: STEAM.textDisabled };

/**
 * One choice on a wizard page: its own rounded row (`.wowdeck-choice`,
 * owner 2026-12-08: stacked rows read as one grey block), Steam's green
 * check on the chosen one. A chooses it and moves on, as Next does for the
 * checked one. A greyed choice stays focusable so its reason can be read
 * (G3), but A does nothing on it.
 */
function ChoiceRow({
  view,
  rowKey,
  label,
  description,
  chosen,
  grey = false,
  okLabel = "Next",
  onClick,
  onFocus,
  data,
}: {
  view: string;
  rowKey: string;
  label: ReactNode;
  description?: ReactNode;
  chosen: boolean;
  grey?: boolean;
  /** What A does, named in the footer; null when A does nothing yet. */
  okLabel?: string | null;
  onClick: () => void;
  /** The row took focus (the branding page's preview follows it). */
  onFocus?: () => void;
  /** Test hooks on the row's wrapper, as `data-*` attributes. */
  data: Record<string, string | boolean>;
}) {
  const attrs = Object.fromEntries(Object.entries(data).map(([k, v]) => [`data-${k}`, String(v)]));
  return (
    <div className="wowdeck-choice" {...attrs} onFocus={onFocus}>
      <Field
        label={grey ? <span style={greyStyle}>{label}</span> : label}
        description={description}
        bottomSeparator="none"
        focusable
        highlightOnFocus
        preferredFocus={chosen}
        ref={(el: HTMLDivElement | null) => registerFocusElement(view, rowKey, el)}
        onClick={onClick}
        {...(grey || okLabel === null ? {} : { onOKActionDescription: okLabel })}
      >
        {chosen && !grey && (
          <RowGlyph>
            <FaCheck style={checkStyle} />
          </RowGlyph>
        )}
      </Field>
    </div>
  );
}

/**
 * Steam's section header with 8 px under its line (S10), so the line
 * never touches the first row (owner, 2026-12-08).
 */
function SectionHeader({ children }: { children: ReactNode }) {
  return (
    <>
      <DialogControlsSectionHeader>{children}</DialogControlsSectionHeader>
      <div style={{ height: "8px" }} />
    </>
  );
}

/** A line of information: no focus, since A would do nothing on it (owner, 2026-12-08). */
function InfoRow({
  label,
  description,
  children,
}: {
  label: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Field
      label={label}
      description={
        description === undefined ? undefined : <span style={descriptionStyle}>{description}</span>
      }
    >
      {children}
    </Field>
  );
}

/** A loading line: a spinner after its text. */
function LoadingRow({ label }: { label: string }) {
  return (
    <InfoRow label={label}>
      <RowGlyph>
        <Spinner style={{ width: "1em" }} />
      </RowGlyph>
    </InfoRow>
  );
}

/** The Try again of the failed read `read`, as its page's stop (usePageFocus). */
const tryAgain = (read: "clients" | "clientSize" | "wowFolders" | "battleNets"): PageStop => ({
  view: `installWow.tryAgain.${read}`,
  key: "tryAgain",
});

/** A failed read: why, and Try again, the one action. Its page's `focus` starts on it. */
function ReadFailed({
  label,
  error,
  retry,
  stop,
  focus,
}: {
  label: string;
  error: string;
  retry: () => void;
  stop: PageStop;
  focus: PageFocus;
}) {
  const row = useRef<HTMLDivElement>(null);
  // Before the row goes: Steam may put focus elsewhere once it has.
  useLayoutEffect(() => {
    const here = row.current;
    return () => focus.going(here);
  }, []);
  return (
    <>
      <InfoRow label={label} description={error} />
      <div className="wowdeck-choice" ref={row}>
        <Field
          label="Try again"
          bottomSeparator="none"
          focusable
          highlightOnFocus
          preferredFocus
          ref={(el: HTMLDivElement | null) => registerFocusElement(stop.view, stop.key, el)}
          onClick={retry}
        />
      </div>
    </>
  );
}

/**
 * The client page: the WoW clients still live, the chosen one (the first
 * until the player picks) checked and focused. A on a client chooses it and
 * moves on.
 */
function ClientPage({ wizard }: { wizard: InstallWowStore }) {
  const { data, error, refresh } = useResource(wizard.clients, MACHINE_KEY);
  const chosen = wizard.client();
  // Steam's preferredFocus counts only when the modal opens, not when B
  // brings this page back (DEVICE kaptan 2026-12-03), so focus it here.
  const chosenUid = chosen?.versionUid;
  const focus = usePageFocus(
    !data && error ? tryAgain("clients") : chosenUid ? { view: CLIENT_ROWS, key: chosenUid } : null,
  );

  if (!data && error) {
    return (
      <DialogControlsSection>
        <ReadFailed
          label="Couldn't load the WoW clients"
          error={error}
          retry={() => void refresh()}
          stop={tryAgain("clients")}
          focus={focus}
        />
      </DialogControlsSection>
    );
  }
  if (!data) {
    return (
      <DialogControlsSection>
        <LoadingRow label="Loading WoW clients…" />
      </DialogControlsSection>
    );
  }
  if (data.length === 0) {
    return (
      <DialogControlsSection>
        <InfoRow
          label="No WoW client can be installed right now"
          description="Blizzard offers none at the moment"
        />
      </DialogControlsSection>
    );
  }
  return (
    <DialogControlsSection>
      <SectionHeader>WoW client</SectionHeader>
      {data.map((client) => (
        <ChoiceRow
          key={client.versionUid}
          view={CLIENT_ROWS}
          rowKey={client.versionUid}
          data={{ client: client.versionUid }}
          label={client.name}
          chosen={client.versionUid === chosenUid}
          onClick={() => wizard.chooseClient(client.versionUid)}
        />
      ))}
    </DialogControlsSection>
  );
}

/** The location page's rows' focus memory, by WoW folder (and CUSTOM_ROW). */
export const FOLDER_ROWS = "installWow.wowFolder";
const CUSTOM_ROW = "custom";

/**
 * What a WoW folder row says under its path: the room the client needs up
 * to (rounded up, so it never reads lower) once known, and the free space
 * on its drive; "Only" when that is too little.
 */
function spaceFacts(choice: WowFolderChoice, needs: number | null, room: Room): string[] {
  const free =
    choice.freeBytes === null
      ? "Free space unknown"
      : `${room === "short" ? "Only " : ""}${formatBytes(choice.freeBytes)} free`;
  return needs === null ? [free] : [`Needs up to ${formatBytes(needs, "up")}`, free];
}

/**
 * Above the folders: the room the client needs is still being read, or its
 * read failed (why, and Try again). No folder can be chosen meanwhile.
 */
function ClientSizeStatus({ wizard, focus }: { wizard: InstallWowStore; focus: PageFocus }) {
  const client = wizard.client();
  const { data, error, refresh } = useResource(wizard.clientSize, client?.versionUid ?? null);
  if (!client || data !== null) return null;
  if (error) {
    return (
      <ReadFailed
        label={`Couldn't read how much room ${client.name} needs`}
        error={error}
        retry={() => void refresh()}
        stop={tryAgain("clientSize")}
        focus={focus}
      />
    );
  }
  return <LoadingRow label={`Reading how much room ${client.name} needs…`} />;
}

/**
 * What a WoW folder's row reads: a card by its name from the engine (its
 * label, or "SD card" or "USB drive"; GLOSSARY: Card), since an unlabelled
 * card's path holds its UUID; any other folder by its path.
 */
function folderLabel(choice: WowFolderChoice): string {
  return choice.kind === "card" && choice.card ? choice.card : choice.folder;
}

/**
 * The location page: the WoW folders the engine offers (the default
 * preselected, then Linux-formatted cards), the player's own pick, and
 * Custom, which opens Add WoW folder's picker. Each row shows its drive's
 * free space. A on a folder chooses it and moves on; a refused pick says
 * why on the Custom row and keeps the earlier choice.
 */
function LocationPage({ wizard }: { wizard: InstallWowStore }) {
  const { data, error, refresh } = useResource(
    wizard.wowFolders,
    wizard.client()?.versionUid ?? null,
  );
  const size = useResource(wizard.clientSize, wizard.client()?.versionUid ?? null);
  const needs = size.data;
  const { refusal } = useSyncExternalStore(wizard.subscribe, wizard.get);
  const chosen = wizard.wowFolder();
  const chosenFolder = chosen?.folder;
  // As on the client page: B from the next page brings this one back.
  const focus = usePageFocus(
    needs === null && size.error
      ? tryAgain("clientSize")
      : !data && error
        ? tryAgain("wowFolders")
        : chosenFolder
          ? { view: FOLDER_ROWS, key: chosenFolder }
          : null,
  );

  const pickCustom = async () => {
    const picked = await openFolderPicker();
    if (picked !== null) await wizard.pickWowFolder(picked);
    const now = wizard.get();
    requestFocus(
      FOLDER_ROWS,
      picked !== null && !now.refusal && now.wowFolder ? now.wowFolder.folder : CUSTOM_ROW,
    );
  };

  const offered = data ?? [];
  const rows =
    chosen && !offered.some((c) => c.folder === chosen.folder) ? [...offered, chosen] : offered;

  return (
    <DialogControlsSection>
      <SectionHeader>WoW folder</SectionHeader>
      <ClientSizeStatus wizard={wizard} focus={focus} />
      {!data && error && (
        <ReadFailed
          label="Couldn't read where WoW can go"
          error={error}
          retry={() => void refresh()}
          stop={tryAgain("wowFolders")}
          focus={focus}
        />
      )}
      {!data && !error && <LoadingRow label="Loading where WoW can go…" />}
      {rows.map((choice) => {
        const room = wizard.room(choice);
        // A card whose own Battle.net the engine refuses for the client (#442).
        const refused = wizard.refusal(choice);
        const taken = refused !== null;
        // Greyed out like a switched-off row (S23), and it carries no check
        // even when it is the default (DEVICE kaptan 2026-12-03: a checked
        // grey row read as chosen).
        const grey = room === "short" || taken;
        const factStyle = grey ? { ...descriptionStyle, ...greyStyle } : descriptionStyle;
        return (
          <ChoiceRow
            key={choice.folder}
            view={FOLDER_ROWS}
            rowKey={choice.folder}
            data={{ "wow-folder": choice.folder, room, taken }}
            label={folderLabel(choice)}
            description={
              refused ? (
                <span style={factStyle}>{refusalText(refused, wizard.client()?.name)}</span>
              ) : (
                <FactLine facts={spaceFacts(choice, needs, room)} style={factStyle} />
              )
            }
            chosen={choice.folder === chosenFolder}
            grey={grey}
            okLabel={room === "enough" ? "Next" : null}
            onClick={() => wizard.chooseWowFolder(choice)}
          />
        );
      })}
      <ChoiceRow
        view={FOLDER_ROWS}
        rowKey={CUSTOM_ROW}
        data={{ "wow-folder": CUSTOM_ROW }}
        label="Custom"
        description={<span style={descriptionStyle}>{refusal ?? "Choose a folder"}</span>}
        chosen={false}
        okLabel="Choose"
        onClick={() => void pickCustom()}
      />
    </DialogControlsSection>
  );
}

/** The Battle.net page's rows' focus memory, by appid (and NEW_ROW). */
export const BATTLE_NET_ROWS = "installWow.battleNet";
const NEW_ROW = "new";

/** What an existing Battle.net row says: it can be used, or why not. */
function battleNetFacts(wizard: InstallWowStore, battleNet: ExistingBattleNet): string {
  return wizard.hasClient(battleNet)
    ? refusalText("has_client", wizard.client()?.name)
    : "Use the Battle.net you have";
}

/**
 * The Battle.net page, shown only while a Battle.net is already here: each
 * one, the chosen one (at first the first that can take the client)
 * checked and focused, and "Set up a new Battle.net" below them. A on a
 * row chooses it and moves on. A Battle.net that already has the chosen
 * client is greyed out: its Agent can't download a second copy.
 */
function BattleNetPage({ wizard }: { wizard: InstallWowStore }) {
  // Subscribed for its updates; a card's own Battle.net is never offered here.
  useResource(wizard.battleNets, MACHINE_KEY);
  const data = wizard.machineBattleNets();
  useSyncExternalStore(wizard.subscribe, wizard.get);
  const choice = wizard.battleNet();
  const chosen = choice?.kind === "existing" ? String(choice.appId) : choice ? NEW_ROW : undefined;
  // As on the client page: B from the next page brings this one back.
  useEffect(() => {
    if (chosen) requestFocus(BATTLE_NET_ROWS, chosen);
  }, [chosen !== undefined]);

  return (
    <DialogControlsSection>
      <SectionHeader>Battle.net</SectionHeader>
      {(data ?? []).map((battleNet) => {
        const key = String(battleNet.appId);
        const grey = wizard.hasClient(battleNet);
        return (
          <ChoiceRow
            key={key}
            view={BATTLE_NET_ROWS}
            rowKey={key}
            data={{ "battle-net": key, usable: !grey }}
            label={battleNet.name || "Battle.net"}
            description={
              <span style={grey ? { ...descriptionStyle, ...greyStyle } : descriptionStyle}>
                {battleNetFacts(wizard, battleNet)}
              </span>
            }
            chosen={key === chosen}
            grey={grey}
            onClick={() => wizard.chooseBattleNet(battleNet.appId)}
          />
        );
      })}
      <ChoiceRow
        view={BATTLE_NET_ROWS}
        rowKey={NEW_ROW}
        data={{ "battle-net": NEW_ROW }}
        label="Set up a new Battle.net"
        description={
          <span style={descriptionStyle}>Installs another Battle.net from Blizzard</span>
        }
        chosen={chosen === NEW_ROW}
        onClick={() => wizard.chooseBattleNet("new")}
      />
    </DialogControlsSection>
  );
}

/** The branding page's rows' focus memory, by branding and set (`brandingKey`). */
export const BRANDING_ROWS = "installWow.branding";

/** One set's art in `slot` as a data URL (install.artwork), and whether its read failed. */
function useArt(
  wizard: InstallWowStore,
  choice: ShortcutBranding,
  slot: ArtworkSlot,
): { src: string | null; failed: boolean } {
  const { data, error } = useResource(wizard.artworkPreview, previewKey(choice, slot));
  return { src: data, failed: data === null && error !== null };
}

const fill = { position: "absolute", inset: 0, width: "100%", height: "100%" } as const;

/**
 * The focused set as Steam's game page shows it: its hero art across the
 * top, darkened toward the bottom, with its logo on it (the name in text
 * when there is no logo). It follows focus.
 */
function BrandingBanner({
  wizard,
  choice,
  name,
}: {
  wizard: InstallWowStore;
  choice: ShortcutBranding;
  name: string;
}) {
  const hero = useArt(wizard, choice, "hero");
  const logo = useArt(wizard, choice, "logo");
  return (
    <div
      data-banner={brandingKey(choice)}
      style={{
        position: "relative",
        height: "150px",
        borderRadius: "4px",
        overflow: "hidden",
        background: "rgba(255,255,255,.06)",
        marginBottom: "16px",
      }}
    >
      {hero.src && <img src={hero.src} alt="" style={{ ...fill, objectFit: "cover" }} />}
      <div
        style={{
          ...fill,
          background: "linear-gradient(to top, rgba(14,20,27,.9) 0%, rgba(14,20,27,0) 65%)",
        }}
      />
      {logo.src ? (
        <img
          src={logo.src}
          alt=""
          data-logo=""
          style={{
            position: "absolute",
            left: "16px",
            bottom: "12px",
            maxHeight: "60%",
            maxWidth: "45%",
            objectFit: "contain",
          }}
        />
      ) : (
        logo.failed && (
          <span
            style={{
              position: "absolute",
              left: "16px",
              bottom: "12px",
              fontSize: STEAM_FONT.header,
              color: STEAM.header,
            }}
          >
            {name}
          </span>
        )
      )}
      {!hero.src && !hero.failed && (
        <span style={{ position: "absolute", right: "12px", top: "12px" }}>
          <Spinner style={{ width: "24px" }} />
        </span>
      )}
    </div>
  );
}

/** The set's icon before its name, as the library shows it; an empty square until it loads. */
function BrandingIcon({ wizard, choice }: { wizard: InstallWowStore; choice: ShortcutBranding }) {
  const icon = useArt(wizard, choice, "icon");
  const box = { width: "28px", height: "28px", flex: "none", borderRadius: "4px" } as const;
  return icon.src ? (
    <img src={icon.src} alt="" style={box} />
  ) : (
    <span style={{ ...box, background: "rgba(255,255,255,.06)" }} />
  );
}

/** The focused set's library capsule, beside the rows, as Steam's library shelf shows it. */
function CapsulePreview({ wizard, choice }: { wizard: InstallWowStore; choice: ShortcutBranding }) {
  const grid = useArt(wizard, choice, "grid");
  return (
    <div
      data-preview={brandingKey(choice)}
      style={{
        width: "120px",
        aspectRatio: "2 / 3",
        flex: "none",
        borderRadius: "4px",
        background: "rgba(255,255,255,.06)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
      }}
    >
      {grid.src ? (
        <img src={grid.src} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      ) : grid.failed ? (
        <span style={{ ...descriptionStyle, textAlign: "center" }}>No preview</span>
      ) : (
        <Spinner style={{ width: "24px" }} />
      )}
    </div>
  );
}

/**
 * The branding page, before Start (owner, 2026-12-08: no choice after the
 * long setup): the focused set's banner on top, then one row per branding
 * and artwork set from the catalogue (Brandings.ts), each with its icon,
 * its name, and its faction in grey where it has two (the faction isn't
 * part of the name). The chosen one (at first the preselection) is
 * checked and focused, and the focused set's capsule sits beside the rows.
 * A on a row chooses it and moves on; the shortcut is created under it.
 */
function BrandingPage({ wizard }: { wizard: InstallWowStore }) {
  useSyncExternalStore(wizard.subscribe, wizard.get);
  const choice = wizard.branding();
  const chosen = choice ? brandingKey(choice) : undefined;
  const choices = brandingChoices();
  const [focused, setFocused] = useState<string | undefined>(chosen);
  useEffect(() => {
    if (chosen) requestFocus(BRANDING_ROWS, chosen);
  }, [chosen !== undefined]);
  const shown = choices.find((c) => brandingKey(c.branding) === (focused ?? chosen));
  return (
    <DialogControlsSection>
      <SectionHeader>Library name and artwork</SectionHeader>
      {shown && <BrandingBanner wizard={wizard} choice={shown.branding} name={shown.name} />}
      <div style={{ display: "flex", gap: "16px", alignItems: "flex-start" }}>
        {/* In the catalogue's order down each column; the pad moves by position (S40). */}
        <Focusable
          flow-children="geometric"
          style={{
            flex: 1,
            minWidth: 0,
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gridTemplateRows: `repeat(${Math.ceil(choices.length / 2)}, auto)`,
            gridAutoFlow: "column",
            columnGap: "8px",
          }}
        >
          {choices.map(({ branding, name, faction }) => {
            const key = brandingKey(branding);
            return (
              <ChoiceRow
                key={key}
                view={BRANDING_ROWS}
                rowKey={key}
                data={{ branding: key }}
                label={
                  <span style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                    <BrandingIcon wizard={wizard} choice={branding} />
                    <span data-name="">{name}</span>
                    {faction && (
                      <span
                        data-faction=""
                        style={{ color: STEAM.textMuted, fontWeight: "normal" }}
                      >
                        {faction}
                      </span>
                    )}
                  </span>
                }
                chosen={key === chosen}
                onClick={() => wizard.chooseBranding(branding)}
                onFocus={() => setFocused(key)}
              />
            );
          })}
        </Focusable>
        {shown && <CapsulePreview wizard={wizard} choice={shown.branding} />}
      </div>
    </DialogControlsSection>
  );
}

/**
 * The footer's primary button, focused where the page has nothing to
 * choose (S21): Start, Try again, Open Battle.net, OK.
 */
export const PRIMARY_BUTTON = { view: "installWow.primary", key: "primary" } as const;
/** The footer's other button: Cancel, Back or Close. */
const SECONDARY_BUTTON = { view: "installWow.secondary", key: "secondary" } as const;

/**
 * The Battle.net line: whether WoWDeck is still checking for a Battle.net,
 * couldn't (why, and Try again), uses the player's own (on a card, the
 * card's own), or sets up a new one, on the card when the location is one.
 */
function BattleNetLine({ wizard, focus }: { wizard: InstallWowStore; focus: PageFocus }) {
  const { data, error, refresh } = useResource(wizard.battleNets, MACHINE_KEY);
  const choice = wizard.battleNet();
  const card = wizard.card();
  if (!data && error) {
    return (
      <ReadFailed
        label="Couldn't check for Battle.net"
        error={error}
        retry={() => void refresh()}
        stop={tryAgain("battleNets")}
        focus={focus}
      />
    );
  }
  if (choice?.kind === "found" && card) {
    // The card's own, which Start adds to Steam (#442).
    return <InfoRow label="Battle.net" description={`Use the Battle.net on ${card.name}`} />;
  }
  if (choice?.kind === "existing") {
    // On a card it is the card's own (ADR 0025, #419).
    return (
      <InfoRow
        label={choice.name || "Battle.net"}
        description={card ? `Use the Battle.net on ${card.name}` : "Use the Battle.net you have"}
      />
    );
  }
  if (!data) {
    return (
      <InfoRow label="Battle.net" description="Checking for Battle.net…">
        <RowGlyph>
          <Spinner style={{ width: "1em" }} />
        </RowGlyph>
      </InfoRow>
    );
  }
  return (
    <InfoRow
      label="Battle.net"
      description={
        card
          ? `WoWDeck sets up a new Battle.net on ${card.name}`
          : "WoWDeck sets up a new Battle.net"
      }
    />
  );
}

/**
 * The start page: what Start will do, as plain lines (the client, the WoW
 * folder, the language, the library name, the Battle.net path), and why
 * the last Start didn't run. Start is the footer's primary button; it
 * stays disabled until everything is known and the folder has room.
 */
function StartPage({ wizard }: { wizard: InstallWowStore }) {
  useSyncExternalStore(wizard.subscribe, wizard.get);
  const client = wizard.client();
  const folder = wizard.wowFolder();
  const needs = useResource(wizard.clientSize, client?.versionUid ?? null).data;
  // Re-render as the Battle.net check answers: it decides whether Start can run.
  const battleNets = useResource(wizard.battleNets, MACHINE_KEY);
  const focus = usePageFocus(
    !battleNets.data && battleNets.error ? tryAgain("battleNets") : PRIMARY_BUTTON,
  );
  const inferred = useResource(wizard.locale, MACHINE_KEY).data;
  const run = useSyncExternalStore(wizard.run.subscribe, wizard.run.get);
  const branding = wizard.steps().includes("branding") ? wizard.branding() : null;
  const brandingLabel =
    branding &&
    brandingChoices().find((c) => brandingKey(c.branding) === brandingKey(branding))?.label;
  const runClient = useClientName(wizard, run.phase === "refused" ? run.versionUid : null);

  return (
    <DialogControlsSection>
      <SectionHeader>Ready to install</SectionHeader>
      {client && <InfoRow label={client.name} description="WoW client" />}
      {folder && (
        <Field
          label={folderLabel(folder)}
          description={
            <FactLine
              facts={spaceFacts(folder, needs, wizard.room(folder))}
              style={descriptionStyle}
            />
          }
        />
      )}
      {inferred && <InfoRow label={localeName(inferred.lang)} description="Language, from Steam" />}
      {brandingLabel && (
        <InfoRow label={brandingLabel} description="Name and artwork in your library" />
      )}
      <BattleNetLine wizard={wizard} focus={focus} />
      {run.phase === "refused" && (
        <InfoRow
          label="Couldn't start the download"
          description={`WoWDeck is already downloading ${runClient}. One download runs at a time.`}
        />
      )}
      {run.phase === "unstarted" && (
        <InfoRow label="Couldn't start the download" description={run.reason} />
      )}
    </DialogControlsSection>
  );
}

/** The name of the client `versionUid`, once the client list is known; "WoW" until then. */
function useClientName(wizard: InstallWowStore, versionUid: string | null): string {
  const { data } = useResource(wizard.clients, MACHINE_KEY);
  return data?.find((c) => c.versionUid === versionUid)?.name ?? "WoW";
}

/**
 * The one hint the player needs for Battle.net's first sign-in, with a
 * coloured "Tip:" so it reads as advice, not as more status (owner,
 * 2026-12-08: the old paragraph was grey and too long to be read).
 */
function SignInTip() {
  return (
    <div style={{ fontSize: STEAM_FONT.body, color: STEAM.text, marginTop: "16px" }} data-tip="">
      <span style={{ color: STEAM.primary, fontWeight: "bold" }}>Tip:</span> Tick “Keep me logged
      in” when Battle.net asks you to sign in.
    </div>
  );
}

/** A card carries its Battle.net's sign-in (ADR 0025): say so before the player lends it. */
function CardWarning() {
  return (
    <div style={{ marginTop: "12px" }}>
      <Warning heading="Sign out in Battle.net before you lend this card" />
    </div>
  );
}

/** Battle.net's setup failed: why. Try again (the footer) starts the same run over. */
function SetupFailedPage({ reason }: { reason: string }) {
  return (
    <DialogControlsSection>
      <InfoRow label="Couldn't set up Battle.net" description={reason} />
    </DialogControlsSection>
  );
}

/**
 * The handoff (ADR 0022): the download couldn't start, so the player
 * installs WoW in Battle.net's own window. Open Battle.net (the footer)
 * starts its shortcut through Steam and closes the wizard. Without a
 * connection (#577) the footer's Try again runs the same install instead;
 * `reason` is why the last one started nothing.
 */
function HandoffPage({ handoff, reason }: { handoff: HandoffText; reason: string | null }) {
  return (
    <DialogControlsSection>
      <InfoRow label={handoff.title} description={handoff.text} />
      {handoff.refused && (
        <InfoRow label="Couldn't open Battle.net" description={handoff.refused} />
      )}
      {reason && <InfoRow label="Couldn't try again" description={reason} />}
    </DialogControlsSection>
  );
}

/**
 * The run after Start: Battle.net's setup steps (none for an existing
 * Battle.net), then the run's own, the current one working with a clock;
 * under them the sign-in tip, read while the longest wait runs.
 */
function RunPage({ run }: { run: Extract<InstallRunView, { phase: "running" }> }) {
  // Adopting a card's own Battle.net (#442): the shortcut, then getting it ready, and no setup.
  const setupSteps = run.adopts ? SETUP_STEPS.slice(0, 2) : run.newBattleNet ? SETUP_STEPS : [];
  const client = run.clientName;
  const steps: [string, string][] = [
    ...setupSteps,
    ["agent", "Start Blizzard's downloader"],
    ["download", `Start downloading ${client}`],
  ];
  const current = steps.findIndex(([s]) => s === (run.step === "form" ? "download" : run.step));
  return (
    <>
      <StepRows
        steps={steps}
        current={Math.max(current, 0)}
        progress={run.step === "setup" ? run.setupProgress : null}
      />
      <SignInTip />
      {run.onCard && <CardWarning />}
    </>
  );
}

/**
 * A download under way when the wizard opened (or one whose game page
 * isn't known): it is downloading, and the sign-in tip. OK closes.
 */
function StartedPage({
  wizard,
  versionUid,
  onCard,
}: {
  wizard: InstallWowStore;
  versionUid: string;
  onCard: boolean;
}) {
  const client = useClientName(wizard, versionUid);
  return (
    <>
      <DialogControlsSection>
        <InfoRow label={`${client} is downloading`} />
      </DialogControlsSection>
      <SignInTip />
      {onCard && <CardWarning />}
    </>
  );
}

/** While the wizard reads whether a run or a download is under way. */
function CheckingPage() {
  return (
    <DialogControlsSection>
      <LoadingRow label="Loading…" />
    </DialogControlsSection>
  );
}

const PAGES: Partial<Record<WizardStep, (p: { wizard: InstallWowStore }) => ReactNode>> = {
  client: ClientPage,
  location: LocationPage,
  battleNet: BattleNetPage,
  branding: BrandingPage,
  start: StartPage,
};

/** A footer button: its text, what it does, and whether it can now. */
interface FooterButton {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

/** Open Steam's game page of shortcut `appId`, where the download shows (the default `openGamePage`). */
function navigateToGamePage(appId: number): void {
  Navigation.Navigate(`/library/app/${appId}`);
  if (typeof Navigation.CloseSideMenus === "function") Navigation.CloseSideMenus();
}

/**
 * Install WoW: one page per step under a step counter, Back and Next in
 * the footer like Steam's own dialogs (owner, 2026-12-08). A on a choice
 * chooses it and goes forward; Next takes the checked choice; B goes one
 * page back, and on the first page closes the wizard. Its state lives in
 * the wizard store (installWow.ts), so it outlives the QAM panel the
 * modal unmounts (G4). Once a download this modal watched start begins,
 * it closes and opens the game page, which shows the download.
 *
 * Steam's ModalRoot closes the modal after running its onCancel, whatever
 * that does (DEVICE kaptan 2026-12-03: B on page 2 closed the wizard). So
 * past the first page, B is taken before it reaches ModalRoot: by the page
 * and by the footer buttons, whose onCancelButton Steam's nav tree runs first.
 */
export function InstallWowModal({
  wizard = defaultWizard,
  closeModal,
  openGamePage = navigateToGamePage,
}: {
  wizard?: InstallWowStore;
  closeModal: () => void;
  openGamePage?: (appId: number) => void;
}) {
  const { step } = useSyncExternalStore(wizard.subscribe, wizard.get);
  const run = useSyncExternalStore(wizard.run.subscribe, wizard.run.get);
  const [openRefused, setOpenRefused] = useState(false);
  // Read from the first page on: whether a Battle.net is here decides
  // whether the Battle.net page shows, and so the counter.
  useResource(wizard.battleNets, MACHINE_KEY);
  const shown = wizard.steps();
  // Next and Start follow what their page reads (`canNext`): the same keys
  // as the page, so nothing is read twice or early.
  useResource(wizard.clients, MACHINE_KEY);
  const client = wizard.client()?.versionUid ?? null;
  // Read from the client page on: the size list is a large download, and
  // the preselected client's is then ready by the location page.
  const roomRead = step === "client" || step === "location" || step === "start" ? client : null;
  useResource(wizard.clientSize, roomRead);
  useResource(wizard.wowFolders, step === "location" ? client : null);
  useResource(wizard.locale, step === "start" ? MACHINE_KEY : null);

  // A run this modal watched reached the download: go where it shows.
  const watched = useRef(false);
  useEffect(() => {
    if (run.phase === "running") watched.current = true;
    if (run.phase === "started" && watched.current && run.appId !== null) {
      closeModal();
      openGamePage(run.appId);
    }
  }, [run]);

  // After Start the run owns the modal: no counter, no Back, and B closes
  // it without stopping the run (G4). So does a run or a download the
  // engine had under way when the wizard opened, and the read of it.
  const afterStart = run.phase !== "idle" && run.phase !== "refused" && run.phase !== "unstarted";
  const at = shown.indexOf(step);
  const back = () => {
    if (!wizard.back()) closeModal();
  };
  const backOnB =
    at > 0 && !afterStart ? { onCancelButton: back, onCancelActionDescription: "Back" } : {};

  let body: ReactNode;
  let secondary: FooterButton | null = { label: "Close", onClick: closeModal };
  let primary: FooterButton | null = null;
  if (run.phase === "checking") {
    body = <CheckingPage />;
  } else if (run.phase === "started") {
    body = <StartedPage wizard={wizard} versionUid={run.versionUid} onCard={run.onCard} />;
    secondary = null;
    primary = { label: "OK", onClick: closeModal };
  } else if (run.phase === "setupFailed") {
    body = <SetupFailedPage reason={run.reason} />;
    primary = { label: "Try again", onClick: () => void wizard.run.retry() };
  } else if (run.phase === "handoff") {
    const { appId, again } = run;
    // The same handoff as the QAM, the game page and the tile (installDownloadView).
    const handoff = handoffText(again && { code: START_UNREACHABLE_CODE }, openRefused);
    body = <HandoffPage handoff={handoff} reason={run.reason} />;
    primary = {
      label: handoff.button,
      onClick: () => {
        if (again) void wizard.tryAgain(again);
        else if (wizard.openBattleNet(appId)) closeModal();
        else setOpenRefused(true);
      },
    };
  } else if (run.phase === "running") {
    body = <RunPage run={run} />;
  } else {
    const Page = PAGES[step];
    body = Page && <Page wizard={wizard} />;
    secondary = { label: at === 0 ? "Cancel" : "Back", onClick: back };
    primary = {
      label: step === "start" ? "Start" : "Next",
      onClick: () => void wizard.next(),
      disabled: !wizard.canNext(),
    };
  }

  // A page with nothing to choose focuses its primary button (S21). The
  // start page does so itself: its Battle.net check can fail (usePageFocus).
  const focusPrimary =
    run.phase === "setupFailed" || run.phase === "handoff" || run.phase === "started";
  // A run takes the button that started it (Start, Try again) off the page,
  // which leaves Close as its one stop (#578).
  const button = focusPrimary ? PRIMARY_BUTTON : run.phase === "running" ? SECONDARY_BUTTON : null;
  useEffect(() => {
    if (button) requestFocus(button.view, button.key);
  }, [button, run.phase]);

  const buttonStyle = { flex: 1, minWidth: 0 };
  return (
    <ModalRoot
      onCancel={closeModal}
      closeModal={closeModal}
      bAllowFullSize
      className={INSTALL_WOW_DIALOG}
    >
      <DialogHeader>
        <div
          style={{
            display: "flex",
            width: "100%",
            justifyContent: "space-between",
            alignItems: "baseline",
          }}
        >
          <span>Install WoW</span>
          {!afterStart && (
            <span style={counterStyle}>
              {at + 1} of {shown.length}
            </span>
          )}
        </div>
      </DialogHeader>
      <DialogBody>
        {/* The shared CSS: the choice rows, the scroll buffer and FactLine's wrapping (S33). */}
        <style>{wowdeckSharedStyleCss() + INSTALL_WOW_DIALOG_CSS}</style>
        <ScrollBuffer>
          <Focusable {...backOnB}>{body}</Focusable>
        </ScrollBuffer>
      </DialogBody>
      <DialogFooter>
        <Focusable
          flow-children="row"
          style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}
          {...backOnB}
        >
          {secondary && (
            <DialogButton
              style={buttonStyle}
              {...backOnB}
              ref={(el: HTMLDivElement | null) =>
                registerFocusElement(SECONDARY_BUTTON.view, SECONDARY_BUTTON.key, el)
              }
              onClick={secondary.onClick}
            >
              {secondary.label}
            </DialogButton>
          )}
          {primary && (
            <DialogButtonPrimary
              style={buttonStyle}
              {...backOnB}
              disabled={primary.disabled}
              ref={(el: HTMLDivElement | null) =>
                registerFocusElement(PRIMARY_BUTTON.view, PRIMARY_BUTTON.key, el)
              }
              onClick={primary.onClick}
            >
              {primary.label}
            </DialogButtonPrimary>
          )}
        </Focusable>
      </DialogFooter>
    </ModalRoot>
  );
}

/** The wizard's dialog class: its width (INSTALL_WOW_DIALOG_CSS). */
const INSTALL_WOW_DIALOG = "wowdeck-install-wow";

/**
 * The wizard is wider than Steam's 660 px dialog so that the branding
 * page's rows fit in two columns beside the capsule, and the page fits a
 * Deck's 800 px high screen with its footer in view. In one column the
 * page was 860 px high, where the modal has 670 (DEVICE 2026-12-09,
 * 1280 x 800 viewport). Every page takes the width, so it doesn't jump
 * between pages. Three classes outrank Steam's own width rule (two).
 */
const INSTALL_WOW_DIALOG_CSS = `.DialogContent._DialogLayout.${INSTALL_WOW_DIALOG} {
  width: min(1000px, 88vw);
}
`;

type Show = (element: ReactNode) => { Close: () => void };

/**
 * Open Install WoW from Find WoW's button. The modal unmounts the QAM panel
 * (G4); closing it starts the next wizard afresh and puts focus back on the
 * button (S36). `show` swaps Steam's showModal in tests.
 */
export function openInstallWowModal({
  wizard = defaultWizard,
  show = (element) =>
    showModal(element, window, { strTitle: "Install WoW", bHideMainWindowForPopouts: false }),
}: { wizard?: InstallWowStore; show?: Show } = {}): void {
  rememberFocus(INSTALL_WOW_ROW.view, INSTALL_WOW_ROW.key);
  wizard.reset();
  void wizard.attach();
  let closed = false;
  // ModalRoot may call both onCancel and closeModal for one B.
  const close = () => {
    if (closed) return;
    closed = true;
    modal.Close();
    wizard.reset();
    requestFocus(INSTALL_WOW_ROW.view, INSTALL_WOW_ROW.key);
  };
  const modal = show(<InstallWowModal wizard={wizard} closeModal={close} />);
}
