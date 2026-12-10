/**
 * Rattachement des règlements à leur exercice (10/12/2026), sur le serveur :
 * une facture payée en 2026 est antidatée au 20/12/2025 le temps du test,
 * puis remise à sa date. Compte de démonstration « propriétaire » seulement.
 * Usage : E2E_BASE_URL=http://localhost:3100 npx tsx scripts/e2e/exercice-reglement.ts
 */
import { createClient } from "@supabase/supabase-js";
import { openSession, verifier, bilan } from "./lib.mjs";
const base = process.env.E2E_BASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(base)) throw new Error("serveur local seulement");
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
(async () => {
  const t = await openSession("propriétaire");
  const cand = (await db.from("invoices").select("id, paid_at, invoice_type").eq("user_id", t.userId).eq("status", "paid").gte("paid_at", "2026-01-01").lte("paid_at", "2026-12-31").neq("invoice_type", "avoir").order("paid_at").limit(1)).data ?? [];
  if (!cand.length) throw new Error("aucune facture payée en 2026");
  const F = cand[0].id;
  const avant = (await db.from("invoices").select("issue_date, paid_at, invoice_number, status").eq("id", F).single()).data!;
  const num = avant.invoice_number;
  const fec = async (y: string) => (await (await fetch(`${base}/api/export/fec?year=${y}`, { headers: { cookie: t.cookie } })).text()).split(/\r?\n/).map((l) => l.split("\t"));
  try {
    const { error } = await db.from("invoices").update({ issue_date: "2025-12-20" }).eq("id", F);
    if (error) throw new Error(error.message);
    const y25 = await fec("2025"), y26 = await fec("2026");
    const libs = (f: string[][]) => f.filter((c) => c[8] === num).map((c) => c[10]);
    console.log("2025:", [...new Set(libs(y25))].join(" | "));
    console.log("2026:", [...new Set(libs(y26))].join(" | "));
    verifier("FEC 2025 : la vente de la facture émise le 20/12/2025", libs(y25).some((l) => l?.startsWith(`Facture ${num}`)));
    verifier("FEC 2025 : PAS son règlement de 2026", !libs(y25).some((l) => /^Reglement/.test(l ?? "")));
    verifier("FEC 2025 : aucune écriture datée de 2026", y25.slice(1).filter((c) => c.length > 12).every((c) => c[3]?.startsWith("2025")));
    verifier("FEC 2026 : son règlement, daté de son paiement", y26.some((c) => c[8] === num && c[10]?.startsWith(`Reglement ${num}`) && c[3]?.startsWith("2026")));
    verifier("FEC 2026 : PAS de seconde vente de cette facture", !libs(y26).some((l) => l?.startsWith(`Facture ${num}`)));
    verifier("FEC 2026 : règlement non lettré (sa facture est dans l'export 2025)", y26.filter((c) => c[8] === num && c[4] === "411000").every((c) => !c[13]));
    const solde = (f: string[][]) => Math.round(f.filter((c) => c[8] === num && c[4] === "411000").reduce((s, c) => s + Number(c[11].replace(",", ".")) - Number(c[12].replace(",", ".")), 0) * 100) / 100;
    const ttc = Number((await db.from("invoices").select("total_ttc").eq("id", F).single()).data!.total_ttc);
    verifier("2025 + 2026 : client dû fin 2025, soldé par le règlement de 2026", solde(y25) === ttc && solde(y26) === -ttc, `${solde(y25)} ${solde(y26)} / ${ttc}`);
  } finally {
    await db.from("invoices").update({ issue_date: avant.issue_date }).eq("id", F);
    const apres = (await db.from("invoices").select("issue_date").eq("id", F).single()).data!;
    verifier("facture remise à sa date d'origine", apres.issue_date === avant.issue_date);
  }
  bilan();
})().catch((e) => { console.error(e); process.exit(1); });
