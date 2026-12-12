import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

const EXTENSIONS = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
  ["image/svg+xml", "svg"],
]);

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  // Bloquer les utilisateurs Free
  const { data: profile } = await supabase
    .from("profiles")
    .select("plan")
    .eq("id", user.id)
    .single();

  if (!profile || profile.plan === "free") {
    return NextResponse.json(
      { error: "PLAN_REQUIRED", message: "L'upload de logo nécessite le plan Solo ou Pro." },
      { status: 403 }
    );
  }

  const formData = await req.formData();
  const file = formData.get("file") as File | null;
  if (!file) return NextResponse.json({ error: "Fichier manquant" }, { status: 400 });

  // L'extension vient du type vérifié, jamais du nom envoyé par l'appelant : un
  // nom de fichier est un texte libre, il n'entre pas dans un chemin de stockage
  // (garde : check:chemins).
  const ext = EXTENSIONS.get(file.type);
  if (!ext) return NextResponse.json({ error: "Format non supporté (PNG, JPG, WebP, SVG)" }, { status: 400 });
  if (file.size > 2 * 1024 * 1024) return NextResponse.json({ error: "Fichier trop lourd (max 2 Mo)" }, { status: 400 });

  const path = `logos/${user.id}.${ext}`;
  const buffer = Buffer.from(await file.arrayBuffer());

  const admin = createAdminClient();
  const { error: uploadError } = await admin.storage
    .from("avatars")
    .upload(path, buffer, { contentType: file.type, upsert: true });

  if (uploadError) return NextResponse.json({ error: uploadError.message }, { status: 500 });

  const { data: { publicUrl } } = admin.storage.from("avatars").getPublicUrl(path);

  await supabase.from("profiles").update({ logo_url: publicUrl }).eq("id", user.id);

  return NextResponse.json({ logo_url: publicUrl });
}

export async function DELETE() {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  await supabase.from("profiles").update({ logo_url: null }).eq("id", user.id);
  return NextResponse.json({ success: true });
}
