import type { ResolvedConfig } from "../types.js";
import { bankEntryEnabled, canReadBank, canWriteBank, userBankEntry } from "../config/banks.js";

export type BankOperationMode = "read" | "write";

export function resolveOperationBank(args: {
  requestedBank: string | undefined;
  config: ResolvedConfig;
  projectBankId: string;
  mode?: BankOperationMode;
}): string {
  const requested = args.requestedBank?.trim();
  const mode = args.mode ?? "read";
  const configuredBanks = (args.config.banks ?? []).filter((entry) => bankEntryEnabled(entry));

  const checkEntryAccess = (entry: (typeof configuredBanks)[number], resolvedId: string): string => {
    if (mode === "write" && !canWriteBank(entry)) {
      throw new Error(
        `Hindsight bank write denied: '${resolvedId}' is read-only for this agent.`,
      );
    }
    if (mode === "read" && !canReadBank(entry)) {
      throw new Error(
        `Hindsight bank read denied: '${resolvedId}' is write-only for this agent.`,
      );
    }
    return resolvedId;
  };

  if (!requested || requested === "project") {
    const projEntry = configuredBanks.find(
      (e) =>
        e.alias === "project" ||
        e.id === "project" ||
        (e.bankId && e.bankId === args.projectBankId),
    );
    if (projEntry) {
      return checkEntryAccess(projEntry, projEntry.bankId || args.projectBankId);
    }
    return args.projectBankId;
  }

  if (requested === "global" || requested === "user") {
    const user = userBankEntry(args.config);
    if (!user || !bankEntryEnabled(user))
      throw new Error("User Hindsight bank is disabled. Enable the user bank first.");
    if (!user.bankId) throw new Error("User Hindsight bank ID is not configured.");
    return checkEntryAccess(user, user.bankId);
  }

  // Enforce configured bank allowlist & read/write ACL whenever explicit banks are configured
  if (configuredBanks.length > 0) {
    const matched = configuredBanks.find(
      (entry) =>
        entry.id === requested ||
        entry.alias === requested ||
        (entry.bankId && entry.bankId === requested),
    );
    if (!matched) {
      throw new Error(
        `Hindsight bank access denied: '${requested}' is not in this agent's authorized banks.`,
      );
    }
    return checkEntryAccess(
      matched,
      matched.bankId || (matched.alias === "project" || matched.id === "project" ? args.projectBankId : matched.id),
    );
  }

  return requested;
}
