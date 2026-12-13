import { NextResponse } from "next/server";
import { getModelAliases, setModelAlias, deleteModelAlias } from "@/models";
import { getComboByName, getInjectVariants } from "@/lib/localDb";
import { cleanModelAliasInput, modelAliasConflict } from "@/lib/modelAliasValidation";
import { invalidateModelsCatalogCache } from "@/lib/modelsCatalogCache";

export const dynamic = "force-dynamic";

// GET /api/models/alias - Get all aliases
export async function GET() {
  try {
    const aliases = await getModelAliases();
    return NextResponse.json({ aliases });
  } catch (error) {
    console.log("Error fetching aliases:", error);
    return NextResponse.json({ error: "Failed to fetch aliases" }, { status: 500 });
  }
}

// PUT /api/models/alias - Set model alias
export async function PUT(request) {
  try {
    const body = await request.json().catch(() => null);
    const clean = cleanModelAliasInput(body);
    if (clean.error) {
      return NextResponse.json({ error: clean.error }, { status: 400 });
    }
    const { alias, model } = clean;

    const [aliases, combo, variants] = await Promise.all([
      getModelAliases(),
      getComboByName(alias).catch(() => null),
      getInjectVariants().catch(() => ({})),
    ]);
    const conflict = modelAliasConflict({ alias, model, aliases, combo, variants });
    if (conflict) {
      return NextResponse.json({ error: conflict.error }, { status: conflict.status });
    }

    await setModelAlias(alias, model);
    invalidateModelsCatalogCache();

    return NextResponse.json({ success: true, model, alias });
  } catch (error) {
    console.log("Error updating alias:", error);
    return NextResponse.json({ error: "Failed to update alias" }, { status: 500 });
  }
}

// DELETE /api/models/alias?alias=xxx - Delete alias
export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const alias = (searchParams.get("alias") || "").trim();

    if (!alias) {
      return NextResponse.json({ error: "Alias required" }, { status: 400 });
    }

    await deleteModelAlias(alias);
    invalidateModelsCatalogCache();

    return NextResponse.json({ success: true });
  } catch (error) {
    console.log("Error deleting alias:", error);
    return NextResponse.json({ error: "Failed to delete alias" }, { status: 500 });
  }
}
