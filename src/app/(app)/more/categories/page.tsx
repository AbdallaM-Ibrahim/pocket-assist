import { redirect } from "next/navigation";
import { CategoriesManager } from "@/components/categories-manager";
import { getSessionUser } from "@/server/api-auth";
import { listCategories } from "@/server/categories";

export default async function CategoriesPage() {
  const user = await getSessionUser();
  if (!user) {
    redirect("/sign-in");
  }

  const categories = await listCategories(user.id);

  return <CategoriesManager initialCategories={categories} />;
}
