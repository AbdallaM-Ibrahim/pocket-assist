import { OfflineQuickEntry } from "@/components/offline-quick-entry";

// Public offline shell page: contains NO server-rendered amounts, balances, or user data.
// Cold-start offline quick entry reads only the local IndexedDB cache for the last verified user.
export default function OfflinePage() {
  return <OfflineQuickEntry />;
}
