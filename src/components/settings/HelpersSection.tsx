import { useEffect } from "react";
import { PanelSection } from "@decky/ui";

import type { ProviderInfo } from "../../types";
import { isHelperSource } from "../../sourceAccess";
import { clearSourceJump } from "../../optionsJump";
import { SourceRows } from "./SourceRows";

interface Props {
  /** Null when they could not be loaded: Addon sources above offers Try again. */
  providers: ProviderInfo[] | null;
}

/**
 * Options' Helpers section, right under Addon sources: the source rows of
 * helpers (isHelperSource), services that work with an account or a
 * third-party site rather than an addon catalog. Hidden while there are
 * none to show.
 */
export function HelpersSection({ providers }: Props) {
  // The Options jump's highlight ends when this section leaves.
  useEffect(() => clearSourceJump, []);
  const helpers = providers?.filter((p) => p.allowEdit && isHelperSource(p.id)) ?? [];
  if (helpers.length === 0) {
    return null;
  }
  return (
    <PanelSection title="Helpers">
      <SourceRows providers={helpers} />
    </PanelSection>
  );
}
