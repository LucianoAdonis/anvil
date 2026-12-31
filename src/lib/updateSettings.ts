import { api } from "./api";

// Consult the stored choice before every automatic request. A failed read or an
// unfinished first-run guide must never be interpreted as permission to connect.
export async function automaticUpdatesAllowed(): Promise<boolean> {
  try {
    const settings = await api.settingsGet();
    return settings?.onboarded === true && settings.update_checks === true;
  } catch {
    return false;
  }
}
