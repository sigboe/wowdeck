/**
 * Install run states the engine can reach (GLOSSARY: Install run), for the
 * frontend's tests. Each is built with the engine's own builders
 * (InstallRun: newRun, runAt, runEnded) from the request the wizard sent,
 * so no test writes a run's fields by hand.
 */

import type {
  InstallRunEnd,
  InstallRunRequest,
  InstallRunState,
  InstallRunStep,
} from "../../backend/src/api/contracts";
import { newRun, runAt, runEnded } from "../../backend/src/wow/install/InstallRun";

/**
 * The run the engine starts for `request`, and the states it moves
 * through. `onCard`: its Battle.net is a card's own; `adopts`: the engine
 * adopts the card's own into the new shortcut (the card's location answer
 * was "found").
 */
export function runStates(request: InstallRunRequest, onCard = false, adopts = false) {
  const first = newRun(request, onCard, adopts);
  return {
    /** install.run's answer: the run on its first step (a new Battle.net's setup, else the Agent). */
    first,
    at: (step: InstallRunStep): InstallRunState => runAt(first, step),
    ended: (
      end: InstallRunEnd,
      step: InstallRunStep = "download",
      error: InstallRunState["error"] = null,
    ): InstallRunState => runEnded(runAt(first, step), end, error),
  };
}
