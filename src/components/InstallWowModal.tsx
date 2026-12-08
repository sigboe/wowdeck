import {
  DialogBody,
  DialogButton,
  DialogControlsSection,
  DialogControlsSectionHeader,
  DialogFooter,
  DialogHeader,
  Field,
  Focusable,
  ModalRoot,
  showModal,
  Spinner,
} from "@decky/ui";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { InstallRunView } from "../installRun";
import { FaCheck } from "react-icons/fa";
import type {
  CardRefusal,
  ExistingBattleNet,
  ShortcutBranding,
  WowFolderChoice,
} from "../../backend/src/api/contracts";
import { brandingChoices } from "../../backend/src/wow/install/Brandings";
import { localeName } from "../blizzardLocale";
import { handoffText } from "../installDownloadView";
import { registerFocusElement, rememberFocus, requestFocus } from "../focusMemory";
import {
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

/** The client rows' focus memory: B from the next page lands on the chosen client (S21). */
export const CLIENT_ROWS = "installWow.client";

const counterStyle = { color: STEAM.textMuted, fontSize: STEAM_FONT.body, fontWeight: "normal" };
const checkStyle = { width: "16px", color: STEAM.positive };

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
  useEffect(() => {
    if (chosenUid) requestFocus(CLIENT_ROWS, chosenUid);
  }, [chosenUid !== undefined]);

  if (!data && error) {
    return (
      <DialogControlsSection>
        <Field
          focusable
          label="Couldn't load the WoW clients"
          description={<span style={descriptionStyle}>{error}</span>}
        />
        <Field
          label="Try again"
          focusable
          highlightOnFocus
          preferredFocus
          onClick={() => void refresh()}
        />
      </DialogControlsSection>
    );
  }

  if (!data) {
    return (
      <DialogControlsSection>
        <Field label="Loading WoW clients…" focusable>
          <RowGlyph>
            <Spinner style={{ width: "1em" }} />
          </RowGlyph>
        </Field>
      </DialogControlsSection>
    );
  }

  if (data.length === 0) {
    return (
      <DialogControlsSection>
        <Field
          focusable
          label="No WoW client can be installed right now"
          description={<span style={descriptionStyle}>Blizzard offers none at the moment</span>}
        />
      </DialogControlsSection>
    );
  }

  return (
    <DialogControlsSection>
      <DialogControlsSectionHeader>WoW client</DialogControlsSectionHeader>
      {data.map((client) => (
        <div key={client.versionUid} data-client={client.versionUid}>
          <Field
            label={client.name}
            focusable
            highlightOnFocus
            preferredFocus={client.versionUid === chosenUid}
            ref={(el: HTMLDivElement | null) =>
              registerFocusElement(CLIENT_ROWS, client.versionUid, el)
            }
            onClick={() => wizard.chooseClient(client.versionUid)}
            onOKActionDescription="Next"
          >
            {client.versionUid === chosenUid && (
              <RowGlyph>
                <FaCheck style={checkStyle} />
              </RowGlyph>
            )}
          </Field>
        </div>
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

const greyStyle = { color: STEAM.textDisabled };

/**
 * Above the folders: the room the client needs is still being read, or its
 * read failed (why, and Try again). No folder can be chosen meanwhile.
 */
function ClientSizeStatus({ wizard }: { wizard: InstallWowStore }) {
  const client = wizard.client();
  const { data, error, refresh } = useResource(wizard.clientSize, client?.versionUid ?? null);
  if (!client || data !== null) return null;
  if (error) {
    return (
      <>
        <Field
          focusable
          label={`Couldn't read how much room ${client.name} needs`}
          description={<span style={descriptionStyle}>{error}</span>}
        />
        <Field label="Try again" focusable highlightOnFocus onClick={() => void refresh()} />
      </>
    );
  }
  return (
    <Field label={`Reading how much room ${client.name} needs…`} focusable>
      <RowGlyph>
        <Spinner style={{ width: "1em" }} />
      </RowGlyph>
    </Field>
  );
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
  const needs = useResource(wizard.clientSize, wizard.client()?.versionUid ?? null).data;
  const { refusal } = useSyncExternalStore(wizard.subscribe, wizard.get);
  const chosen = wizard.wowFolder();
  const chosenFolder = chosen?.folder;
  // As on the client page: B from the next page brings this one back.
  useEffect(() => {
    if (chosenFolder) requestFocus(FOLDER_ROWS, chosenFolder);
  }, [chosenFolder !== undefined]);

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
      <DialogControlsSectionHeader>WoW folder</DialogControlsSectionHeader>
      <ClientSizeStatus wizard={wizard} />
      {!data && error && (
        <>
          <Field
            focusable
            label="Couldn't read where WoW can go"
            description={<span style={descriptionStyle}>{error}</span>}
          />
          <Field label="Try again" focusable highlightOnFocus onClick={() => void refresh()} />
        </>
      )}
      {!data && !error && (
        <Field label="Loading where WoW can go…" focusable>
          <RowGlyph>
            <Spinner style={{ width: "1em" }} />
          </RowGlyph>
        </Field>
      )}
      {rows.map((choice) => {
        const room = wizard.room(choice);
        // A card whose own Battle.net the engine refuses for the client (#442).
        const refused = wizard.refusal(choice);
        const taken = refused !== null;
        // Greyed out like a switched-off row (S23), but still focusable so
        // its reason can be reached (G3); A does nothing on it, and it
        // carries no check even when it is the default (DEVICE kaptan
        // 2026-12-03: a checked grey row read as chosen).
        const grey = room === "short" || taken;
        const factStyle = grey ? { ...descriptionStyle, ...greyStyle } : descriptionStyle;
        return (
          <div
            key={choice.folder}
            data-wow-folder={choice.folder}
            data-room={room}
            data-taken={taken}
          >
            <Field
              label={
                grey ? <span style={greyStyle}>{folderLabel(choice)}</span> : folderLabel(choice)
              }
              description={
                refused ? (
                  <span style={factStyle}>{refusalText(refused, wizard.client()?.name)}</span>
                ) : (
                  <FactLine facts={spaceFacts(choice, needs, room)} style={factStyle} />
                )
              }
              focusable
              highlightOnFocus
              preferredFocus={choice.folder === chosenFolder}
              ref={(el: HTMLDivElement | null) =>
                registerFocusElement(FOLDER_ROWS, choice.folder, el)
              }
              onClick={() => wizard.chooseWowFolder(choice)}
              {...(grey || room !== "enough" ? {} : { onOKActionDescription: "Next" })}
            >
              {choice.folder === chosenFolder && !grey && (
                <RowGlyph>
                  <FaCheck style={checkStyle} />
                </RowGlyph>
              )}
            </Field>
          </div>
        );
      })}
      <div data-wow-folder={CUSTOM_ROW}>
        <Field
          label="Custom"
          description={<span style={descriptionStyle}>{refusal ?? "Choose a folder"}</span>}
          focusable
          highlightOnFocus
          ref={(el: HTMLDivElement | null) => registerFocusElement(FOLDER_ROWS, CUSTOM_ROW, el)}
          onClick={() => void pickCustom()}
          onOKActionDescription="Choose"
        />
      </div>
    </DialogControlsSection>
  );
}

/** Why a card's WoW folder can't take the client, as its row says (C05). */
function refusalText(refused: CardRefusal, client: string | undefined): string {
  switch (refused) {
    case "has_client":
      return `Already has ${client ?? "this WoW client"}`;
    case "not_writable":
      return "Its Battle.net belongs to another user";
    case "unknown_battle_net":
      return "Has a Battle.net WoWDeck didn't set up";
  }
}

/** The Battle.net page's rows' focus memory, by appid (and NEW_ROW). */
export const BATTLE_NET_ROWS = "installWow.battleNet";
const NEW_ROW = "new";

/** What an existing Battle.net row says: it can be used, or why not. */
function battleNetFacts(wizard: InstallWowStore, battleNet: ExistingBattleNet): string {
  return wizard.hasClient(battleNet)
    ? `Already has ${wizard.client()?.name ?? "this WoW client"}`
    : "Use the Battle.net you have";
}

/**
 * The Battle.net page, shown only while a Battle.net is already here: each
 * one, the chosen one (at first the first that can take the client)
 * checked and focused, and "Set up a new Battle.net" below them. A on a
 * row chooses it and moves on to Start. A Battle.net that already has the
 * chosen client is greyed out: its Agent can't download a second copy.
 */
function BattleNetPage({ wizard }: { wizard: InstallWowStore }) {
  // Subscribed for its updates; a card's own Battle.net is never offered here.
  useResource(wizard.battleNets, MACHINE_KEY);
  const data = wizard.machineBattleNets();
  useSyncExternalStore(wizard.subscribe, wizard.get);
  const choice = wizard.battleNet();
  const chosen = choice?.kind === "existing" ? String(choice.appId) : choice ? NEW_ROW : undefined;
  // As on the client page: B from Start brings this one back.
  useEffect(() => {
    if (chosen) requestFocus(BATTLE_NET_ROWS, chosen);
  }, [chosen !== undefined]);

  const check = (key: string) =>
    key === chosen && (
      <RowGlyph>
        <FaCheck style={checkStyle} />
      </RowGlyph>
    );
  return (
    <DialogControlsSection>
      <DialogControlsSectionHeader>Battle.net</DialogControlsSectionHeader>
      {(data ?? []).map((battleNet) => {
        const key = String(battleNet.appId);
        const grey = wizard.hasClient(battleNet);
        const label = battleNet.name || "Battle.net";
        return (
          <div key={key} data-battle-net={key} data-usable={!grey}>
            <Field
              label={grey ? <span style={greyStyle}>{label}</span> : label}
              description={
                <span style={grey ? { ...descriptionStyle, ...greyStyle } : descriptionStyle}>
                  {battleNetFacts(wizard, battleNet)}
                </span>
              }
              focusable
              highlightOnFocus
              preferredFocus={key === chosen}
              ref={(el: HTMLDivElement | null) => registerFocusElement(BATTLE_NET_ROWS, key, el)}
              onClick={() => wizard.chooseBattleNet(battleNet.appId)}
              {...(grey ? {} : { onOKActionDescription: "Next" })}
            >
              {!grey && check(key)}
            </Field>
          </div>
        );
      })}
      <div data-battle-net={NEW_ROW}>
        <Field
          label="Set up a new Battle.net"
          description={
            <span style={descriptionStyle}>Installs another Battle.net from Blizzard</span>
          }
          focusable
          highlightOnFocus
          preferredFocus={chosen === NEW_ROW}
          ref={(el: HTMLDivElement | null) => registerFocusElement(BATTLE_NET_ROWS, NEW_ROW, el)}
          onClick={() => wizard.chooseBattleNet("new")}
          onOKActionDescription="Next"
        >
          {check(NEW_ROW)}
        </Field>
      </div>
    </DialogControlsSection>
  );
}

/** The start page's Start row, focused when the page opens (S21). */
const START_ROW = { view: "installWow.start", key: "start" } as const;

/**
 * The Battle.net row: whether WoWDeck is still checking for a Battle.net,
 * couldn't (why, and Try again), uses the player's own (on a card, the
 * card's own), or sets up a new one, on the card when the location is one.
 */
function BattleNetRow({ wizard }: { wizard: InstallWowStore }) {
  const { data, error, refresh } = useResource(wizard.battleNets, MACHINE_KEY);
  const choice = wizard.battleNet();
  const card = wizard.card();
  if (!data && error) {
    return (
      <>
        <Field
          focusable
          label="Couldn't check for Battle.net"
          description={<span style={descriptionStyle}>{error}</span>}
        />
        <Field label="Try again" focusable highlightOnFocus onClick={() => void refresh()} />
      </>
    );
  }
  if (choice?.kind === "found" && card) {
    // The card's own, which Start adds to Steam (#442).
    return (
      <Field
        label="Battle.net"
        focusable
        description={<span style={descriptionStyle}>Use the Battle.net on {card.name}</span>}
      />
    );
  }
  if (choice?.kind === "existing") {
    // On a card it is the card's own (ADR 0025, #419).
    return (
      <Field
        label={choice.name || "Battle.net"}
        focusable
        description={
          <span style={descriptionStyle}>
            {card ? `Use the Battle.net on ${card.name}` : "Use the Battle.net you have"}
          </span>
        }
      />
    );
  }
  const fresh = card
    ? `WoWDeck sets up a new Battle.net on ${card.name}`
    : "WoWDeck sets up a new Battle.net";
  return (
    <Field
      label="Battle.net"
      focusable
      description={
        <span style={descriptionStyle}>{data ? fresh : "Checking for Battle.net…"}</span>
      }
    >
      {!data && (
        <RowGlyph>
          <Spinner style={{ width: "1em" }} />
        </RowGlyph>
      )}
    </Field>
  );
}

/** Start found another WoWDeck download under way and started nothing. */
function DownloadRunning({ wizard, versionUid }: { wizard: InstallWowStore; versionUid: string }) {
  const client = useClientName(wizard, versionUid);
  return (
    <Field
      focusable
      label="Couldn't start the download"
      description={
        <span style={descriptionStyle}>
          WoWDeck is already downloading {client}. One download runs at a time.
        </span>
      }
    />
  );
}

/** The engine didn't take Start's run, saying why (C01). */
function NotStarted({ reason }: { reason: string }) {
  return (
    <Field
      focusable
      label="Couldn't start the download"
      description={<span style={descriptionStyle}>{reason}</span>}
    />
  );
}

/**
 * The start page: the client and the WoW folder the player chose, the
 * Battle.net path, and Start, which stays disabled until all three are
 * known and the folder has room.
 */
function StartPage({ wizard }: { wizard: InstallWowStore }) {
  useSyncExternalStore(wizard.subscribe, wizard.get);
  const client = wizard.client();
  const folder = wizard.wowFolder();
  const needs = useResource(wizard.clientSize, client?.versionUid ?? null).data;
  // Re-render as the Battle.net check answers: it decides whether Start can run.
  useResource(wizard.battleNets, MACHINE_KEY);
  const inferred = useResource(wizard.locale, MACHINE_KEY).data;
  const canStart = wizard.canStart();
  const kind = wizard.battleNet()?.kind;
  const existing = kind === "existing" || kind === "found";
  const run = useSyncExternalStore(wizard.run.subscribe, wizard.run.get);
  useEffect(() => {
    requestFocus(START_ROW.view, START_ROW.key);
  }, []);

  return (
    <DialogControlsSection>
      <DialogControlsSectionHeader>Ready to install</DialogControlsSectionHeader>
      {client && (
        <Field
          label={client.name}
          focusable
          description={<span style={descriptionStyle}>WoW client</span>}
        />
      )}
      {folder && (
        <Field
          label={folderLabel(folder)}
          focusable
          description={
            <FactLine
              facts={spaceFacts(folder, needs, wizard.room(folder))}
              style={descriptionStyle}
            />
          }
        />
      )}
      {inferred && (
        <Field
          label={localeName(inferred.lang)}
          focusable
          description={<span style={descriptionStyle}>Language, from Steam</span>}
        />
      )}
      <BattleNetRow wizard={wizard} />
      {run.phase === "refused" && <DownloadRunning wizard={wizard} versionUid={run.versionUid} />}
      {run.phase === "unstarted" && <NotStarted reason={run.reason} />}
      <Field
        label="Start"
        description={
          <span style={descriptionStyle}>
            {existing
              ? "Starts the download in this Battle.net"
              : "Sets up Battle.net, then starts the download"}
          </span>
        }
        focusable
        highlightOnFocus
        disabled={!canStart}
        preferredFocus
        ref={(el: HTMLDivElement | null) => registerFocusElement(START_ROW.view, START_ROW.key, el)}
        onClick={() => void wizard.start()}
        {...(canStart ? { onOKActionDescription: "Start" } : {})}
      />
    </DialogControlsSection>
  );
}

/** The run page's step rows' focus memory, by step. */
export const RUN_ROWS = "installWow.run";

/** The row a failed run focuses: Try again, or Open Battle.net (S21). */
const RUN_ACTION = { view: "installWow.runAction", key: "action" } as const;

/** The name of the client `versionUid`, once the client list is known; "WoW" until then. */
function useClientName(wizard: InstallWowStore, versionUid: string | null): string {
  const { data } = useResource(wizard.clients, MACHINE_KEY);
  return data?.find((c) => c.versionUid === versionUid)?.name ?? "WoW";
}

/** A failed run's one action row, focused when it appears. */
function RunAction({
  label,
  description,
  onClick,
}: {
  label: string;
  /** What the row does, or why it didn't; null for none. */
  description: string | null;
  onClick: () => void;
}) {
  useEffect(() => {
    requestFocus(RUN_ACTION.view, RUN_ACTION.key);
  }, []);
  return (
    <Field
      label={label}
      description={
        description === null ? undefined : <span style={descriptionStyle}>{description}</span>
      }
      focusable
      highlightOnFocus
      preferredFocus
      ref={(el: HTMLDivElement | null) => registerFocusElement(RUN_ACTION.view, RUN_ACTION.key, el)}
      onClick={onClick}
      onOKActionDescription={label}
    />
  );
}

/** Battle.net's setup failed: why, and Try again, which starts the same run over. */
function SetupFailedPage({ wizard, reason }: { wizard: InstallWowStore; reason: string }) {
  return (
    <DialogControlsSection>
      <Field
        focusable
        label="Couldn't set up Battle.net"
        description={<span style={descriptionStyle}>{reason}</span>}
      />
      <RunAction
        label="Try again"
        description="Sets up Battle.net, then starts the download"
        onClick={() => void wizard.run.retry()}
      />
    </DialogControlsSection>
  );
}

/**
 * The handoff (ADR 0022): the download couldn't start, so the player
 * installs WoW in Battle.net's own window. Open Battle.net starts its
 * shortcut through Steam and closes the wizard.
 */
function HandoffPage({
  wizard,
  appId,
  close,
}: {
  wizard: InstallWowStore;
  appId: number;
  close: () => void;
}) {
  const [refused, setRefused] = useState(false);
  const open = () => {
    if (wizard.openBattleNet(appId)) close();
    else setRefused(true);
  };
  // The same handoff as the QAM, the game page and the tile (installDownloadView).
  const handoff = handoffText(refused);
  return (
    <DialogControlsSection>
      <Field
        focusable
        label={handoff.title}
        description={<span style={descriptionStyle}>{handoff.text}</span>}
      />
      <RunAction label={handoff.button} description={handoff.refused} onClick={open} />
    </DialogControlsSection>
  );
}

/**
 * The run after Start: Battle.net's setup steps (none for an existing
 * Battle.net), then the run's own, the current one working.
 */
function RunPage({
  wizard,
  run,
}: {
  wizard: InstallWowStore;
  run: Extract<InstallRunView, { phase: "running" }>;
}) {
  // Adopting a card's own Battle.net (#442): the shortcut, then getting it ready, and no setup.
  const setupSteps = run.adopts ? SETUP_STEPS.slice(0, 2) : run.newBattleNet ? SETUP_STEPS : [];
  // Start's row is gone: focus the first step rather than whichever row
  // took its place (DEVICE kaptan 2026-12-03). It stays there as steps move (S26).
  useEffect(() => {
    requestFocus(RUN_ROWS, run.newBattleNet ? SETUP_STEPS[0]![0] : "agent");
  }, []);
  // The run's own client: a reopened wizard starts afresh, with no choice of its own.
  const listed = useClientName(wizard, run.versionUid);
  const client = run.clientName || listed;
  const steps: [string, string][] = [
    ...setupSteps,
    ["agent", "Start Blizzard's downloader"],
    ["download", `Start downloading ${client}`],
  ];
  const current = steps.findIndex(([s]) => s === (run.step === "form" ? "download" : run.step));
  return <StepRows steps={steps} current={Math.max(current, 0)} focusView={RUN_ROWS} />;
}

/** The branding page's rows' focus memory, by branding and set (`brandingKey`). */
export const BRANDING_ROWS = "installWow.branding";

const brandingKey = (choice: ShortcutBranding) => `${choice.branding}/${choice.set}`;

/**
 * The branding page, while the download already runs: one row per branding
 * and artwork set from the catalogue (Brandings.ts), the preselected one
 * checked and focused. A on a row settles on it (renaming the shortcut
 * when the name changes); B keeps the preselection (the modal's B).
 */
function BrandingPage({
  wizard,
  view,
}: {
  wizard: InstallWowStore;
  view: Extract<InstallRunView, { phase: "branding" }>;
}) {
  const client = useClientName(wizard, view.versionUid);
  const preselected = brandingKey(view.preselected);
  // The run page's rows are gone: focus the preselection (S21).
  useEffect(() => {
    if (!view.renaming) requestFocus(BRANDING_ROWS, preselected);
  }, [view.renaming]);
  if (view.renaming) {
    return (
      <DialogControlsSection>
        <Field label="Renaming the shortcut…" focusable>
          <RowGlyph>
            <Spinner style={{ width: "1em" }} />
          </RowGlyph>
        </Field>
      </DialogControlsSection>
    );
  }
  return (
    <DialogControlsSection>
      <Field
        label={`${client} is downloading`}
        focusable
        description={
          <span style={descriptionStyle}>Choose its name and artwork in your library</span>
        }
      />
      <DialogControlsSectionHeader>Library name and artwork</DialogControlsSectionHeader>
      {brandingChoices().map(({ branding, label }) => {
        const key = brandingKey(branding);
        return (
          <div key={key} data-branding={key}>
            <Field
              label={label}
              focusable
              highlightOnFocus
              ref={(el: HTMLDivElement | null) => registerFocusElement(BRANDING_ROWS, key, el)}
              onClick={() => void wizard.run.chooseBranding(branding)}
              onOKActionDescription="Choose"
            >
              {key === preselected && (
                <RowGlyph>
                  <FaCheck style={checkStyle} />
                </RowGlyph>
              )}
            </Field>
          </div>
        );
      })}
    </DialogControlsSection>
  );
}

/** The last page's row; A on it closes the wizard. */
const FIRST_PLAY_ROW = { view: "installWow.firstPlay", key: "firstPlay" } as const;

/**
 * The last page, once the engine took the download: how Battle.net's
 * first Play goes. WoWDeck's patched Play (ADR 0016) is unchanged.
 * `keptName`: Steam didn't rename the shortcut, which kept this name.
 * `onCard`: Battle.net was set up on a card, which carries its "Keep me
 * logged in" (ADR 0025), so the page warns about lending the card.
 */
function FirstPlayPage({
  wizard,
  versionUid,
  keptName,
  onCard,
  close,
}: {
  wizard: InstallWowStore;
  versionUid: string;
  keptName: string | null;
  onCard: boolean;
  close: () => void;
}) {
  const client = useClientName(wizard, versionUid);
  useEffect(() => {
    requestFocus(FIRST_PLAY_ROW.view, FIRST_PLAY_ROW.key);
  }, []);
  return (
    <DialogControlsSection>
      {keptName !== null && (
        <Field
          focusable
          label="Couldn't rename the shortcut"
          description={<span style={descriptionStyle}>It keeps the name {keptName}.</span>}
        />
      )}
      <Field
        label={`${client} is downloading`}
        description={
          <span style={descriptionStyle}>
            Tick Keep me logged in when Battle.net asks you to sign in, then press Play in
            Battle.net.
            {onCard && (
              <span style={{ display: "block" }}>
                Anyone with this card can open your Battle.net. Sign out in Battle.net before you
                lend it.
              </span>
            )}
          </span>
        }
        focusable
        highlightOnFocus
        preferredFocus
        ref={(el: HTMLDivElement | null) =>
          registerFocusElement(FIRST_PLAY_ROW.view, FIRST_PLAY_ROW.key, el)
        }
        onClick={close}
        onOKActionDescription="Close"
      />
    </DialogControlsSection>
  );
}

/** While the wizard reads whether a run or a download is under way. */
function CheckingPage() {
  return (
    <DialogControlsSection>
      <Field label="Loading…" focusable>
        <RowGlyph>
          <Spinner style={{ width: "1em" }} />
        </RowGlyph>
      </Field>
    </DialogControlsSection>
  );
}

const PAGES: Partial<Record<WizardStep, (p: { wizard: InstallWowStore }) => ReactNode>> = {
  client: ClientPage,
  location: LocationPage,
  battleNet: BattleNetPage,
  start: StartPage,
};

/**
 * Install WoW: one page per step under a step counter. A goes forward; B
 * goes one page back, and on the first page closes the wizard. Its state
 * lives in the wizard store (installWow.ts), so it outlives the QAM panel
 * the modal unmounts (G4).
 *
 * Steam's ModalRoot closes the modal after running its onCancel, whatever
 * that does (DEVICE kaptan 2026-12-03: B on page 2 closed the wizard). So
 * past the first page, B is taken before it reaches ModalRoot: by the page
 * and by the footer button, whose onCancelButton Steam's nav tree runs first.
 */
export function InstallWowModal({
  wizard = defaultWizard,
  closeModal,
}: {
  wizard?: InstallWowStore;
  closeModal: () => void;
}) {
  const { step } = useSyncExternalStore(wizard.subscribe, wizard.get);
  const run = useSyncExternalStore(wizard.run.subscribe, wizard.run.get);
  // Read from the first page on: whether a Battle.net is here decides
  // whether the Battle.net page shows, and so the counter.
  useResource(wizard.battleNets, MACHINE_KEY);
  const shown = wizard.steps();
  // After Start the run owns the modal: no counter, no Back, and B closes
  // it without stopping the run (G4). So does a run or a download the
  // engine had under way when the wizard opened, and the read of it.
  const afterStart = run.phase !== "idle" && run.phase !== "refused" && run.phase !== "unstarted";
  const at = shown.indexOf(step);
  const back = () => {
    if (!wizard.back()) closeModal();
  };
  // On the branding page B keeps the preselection and goes on (#408).
  const backOnB =
    run.phase === "branding"
      ? { onCancelButton: () => wizard.run.keepBranding(), onCancelActionDescription: "Keep" }
      : at > 0 && !afterStart
        ? { onCancelButton: back, onCancelActionDescription: "Back" }
        : ({} as const);
  const Page = PAGES[step];
  let body: ReactNode;
  if (run.phase === "checking") body = <CheckingPage />;
  else if (run.phase === "branding") body = <BrandingPage wizard={wizard} view={run} />;
  else if (run.phase === "started")
    body = (
      <FirstPlayPage
        wizard={wizard}
        versionUid={run.versionUid}
        keptName={run.keptName}
        onCard={run.onCard}
        close={closeModal}
      />
    );
  else if (run.phase === "setupFailed")
    body = <SetupFailedPage wizard={wizard} reason={run.reason} />;
  else if (run.phase === "handoff")
    body = <HandoffPage wizard={wizard} appId={run.appId} close={closeModal} />;
  else if (run.phase === "running") body = <RunPage wizard={wizard} run={run} />;
  else body = Page && <Page wizard={wizard} />;

  return (
    <ModalRoot onCancel={closeModal} closeModal={closeModal} bAllowFullSize>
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
        {/* The shared CSS: the scroll buffer and FactLine's wrapping (S33). */}
        <style>{wowdeckSharedStyleCss()}</style>
        <ScrollBuffer>
          <Focusable {...backOnB}>{body}</Focusable>
        </ScrollBuffer>
      </DialogBody>
      <DialogFooter>
        <DialogButton {...backOnB} onClick={afterStart ? closeModal : back}>
          {afterStart ? "Close" : at === 0 ? "Cancel" : "Back"}
        </DialogButton>
      </DialogFooter>
    </ModalRoot>
  );
}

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
