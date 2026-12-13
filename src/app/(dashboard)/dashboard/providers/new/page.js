import { redirect } from "next/navigation";

// Orphan route: nothing links here, and its form posted a shape the
// providers API no longer accepts (dead OAuth button included). Provider
// creation lives on the providers list (Add Compatible / per-provider
// pages), so old bookmarks land there instead of a broken form.
export default function NewProviderPage() {
  redirect("/dashboard/providers");
}
