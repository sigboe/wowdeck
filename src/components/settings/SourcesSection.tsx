import { useEffect } from "react";
import { ButtonItem, PanelSection } from "@decky/ui";

import type { CurseForgeAuthStatus, ProviderInfo } from "../../types";
import { SettingsRow } from "./common";
import { isHelperSource } from "../../sourceAccess";
import { clearSourceJump } from "../../optionsJump";
import { GitHubSourceRow } from "./GitHubSource";
import { SourceRows } from "./SourceRows";

interface Props {
  /** Null when they could not be loaded (a Try again row). */
  providers: ProviderInfo[] | null;
  reloadProviders: () => Promise<void>;
  /** Null while loading. */
  curseForgeAuth: CurseForgeAuthStatus | null;
  /** The key modal saved or cleared a key: reload the CurseForge status. */
  onCurseForgeKeyChanged: () => Promise<void>;
}

/**
 * Each addon source on or off (SourceRows), then GitHub's token row (GitHub
 * is always on). Helpers have their own section below (HelpersSection).
 */
export function SourcesSection({
  providers,
  reloadProviders,
  curseForgeAuth,
  onCurseForgeKeyChanged,
}: Props) {
  // The Options jump's highlight ends when this section leaves.
  useEffect(() => clearSourceJump, []);

  return (
    <PanelSection title="Addon sources">
      {providers === null ? (
        <SettingsRow id="loadProviders">
          <ButtonItem layout="below" onClick={() => void reloadProviders()}>
            Try again
          </ButtonItem>
        </SettingsRow>
      ) : (
        <SourceRows
          providers={providers.filter((p) => p.allowEdit && !isHelperSource(p.id))}
          curseForgeAuth={curseForgeAuth}
          onCurseForgeKeyChanged={onCurseForgeKeyChanged}
        />
      )}
      <GitHubSourceRow />
    </PanelSection>
  );
}
