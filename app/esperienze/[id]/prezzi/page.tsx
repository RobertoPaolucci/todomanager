import Link from "next/link";
import AppShell from "@/components/AppShell";
import SectionCard from "@/components/SectionCard";
import { supabaseServer } from "@/lib/supabase-server";
import { saveExperienceChannelPrices } from "./actions";
import PriceTierEditor from "@/components/PriceTierEditor";

type PageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
};

function valueForInput(value: number | string | null | undefined) {
  if (value === null || value === undefined) return "0";
  return String(value);
}

function valueForOptionalInput(value: number | string | null | undefined) {
  if (value === null || value === undefined) return "";
  return String(value);
}

function formatCurrency(value: number | string | null | undefined) {
  const amount = Number(value || 0);

  return new Intl.NumberFormat("it-IT", {
    style: "currency",
    currency: "EUR",
  }).format(Number.isFinite(amount) ? amount : 0);
}

export default async function PrezziEsperienzaPage({ params, searchParams }: PageProps) {
  const { id } = await params;
  const { error: validationError } = await searchParams;
  const experienceId = Number(id);

  if (!experienceId || Number.isNaN(experienceId)) {
    throw new Error("ID esperienza non valido");
  }

  const [
    { data: experience, error: experienceError },
    { data: channels, error: channelsError },
    { data: prices, error: pricesError },
  ] = await Promise.all([
    supabaseServer
      .from("experiences")
      .select("id, name, supplier_unit_cost, is_group_pricing")
      .eq("id", experienceId)
      .single(),

    supabaseServer
      .from("channels")
      .select("id, name, type")
      .order("name", { ascending: true }),

    supabaseServer
      .from("experience_channel_prices")
      .select(
        "id, channel_id, pricing_mode, price_tiers, your_unit_price, your_child_unit_price, public_unit_price, public_child_unit_price, supplier_adult_unit_cost, supplier_child_unit_cost, currency, notes"
      )
      .eq("experience_id", experienceId),
  ]);

  if (experienceError) {
    throw new Error(`Errore caricamento esperienza: ${experienceError.message}`);
  }

  if (channelsError) {
    throw new Error(`Errore caricamento canali: ${channelsError.message}`);
  }

  if (pricesError) {
    throw new Error(`Errore caricamento prezzi canale: ${pricesError.message}`);
  }

  const baseSupplierAdultCost = Number(experience?.supplier_unit_cost || 0);

  const pricesMap = new Map(
    (prices ?? []).map((price) => [price.channel_id, price])
  );

  return (
    <AppShell title="Prezzi canali" subtitle={experience?.name ?? ""}>
      <div className="w-full xl:w-[1250px] xl:max-w-[calc(100vw-340px)]">
        <div className="mb-4 flex items-center justify-end">
          <Link prefetch={false}
            href="/esperienze"
            className="rounded-xl border border-zinc-300 px-4 py-3 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100"
          >
            ← Torna alle esperienze
          </Link>
        </div>

        <SectionCard title="Prezzi per canale">
          {validationError && <p role="alert" className="mb-4 rounded-xl bg-red-50 p-4 text-sm text-red-700">{validationError}</p>}
          <form action={saveExperienceChannelPrices} className="space-y-6">
            <input type="hidden" name="experience_id" value={experienceId} />

            <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              <strong>Costi fornitore:</strong> ora puoi impostare sia il costo
              fornitore adulto sia il costo fornitore bambino per ogni canale.
              Se lasci vuoto il costo adulto, Todo Manager userà il costo base
              della scheda esperienza:{" "}
              <strong>{formatCurrency(baseSupplierAdultCost)}</strong>.
            </div>

            <p className="text-sm text-zinc-600">
              Incasso: quanto resta a noi per persona dopo la commissione del canale.
              Prezzo cliente: prezzo lordo pagato dal cliente. Costo fornitore: quanto
              dobbiamo riconoscere al fornitore per persona.
            </p>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[1220px] text-left text-sm">
                <thead className="border-b border-zinc-200 text-[10px] font-bold uppercase text-zinc-500">
                  <tr>
                    <th className="w-[210px] py-3 pr-4">Canale</th>
                    <th className="py-3 pr-4">Tipo</th>
                    <th className="w-[140px] py-3 pr-4 text-zinc-900">
                      Incasso adulto
                    </th>
                    <th className="w-[140px] py-3 pr-4 text-zinc-900">
                      Incasso bambino
                    </th>
                    <th className="w-[140px] py-3 pr-4">Prezzo cliente adulto</th>
                    <th className="w-[140px] py-3 pr-4">Prezzo cliente bambino</th>
                    <th className="w-[155px] py-3 pr-4 text-zinc-900">
                      Costo fornitore adulto
                    </th>
                    <th className="w-[155px] py-3 pr-4 text-zinc-900">
                      Costo fornitore bambino
                    </th>
                  </tr>
                </thead>

                <tbody>
                  {(channels ?? []).map((channel) => {
                    const current = pricesMap.get(channel.id);

                    return (
                      <tr
                        key={channel.id}
                        className="border-b border-zinc-100 align-top transition hover:bg-zinc-50/50"
                      >
                        <td className="py-4 pr-4">
                          <div className="font-medium text-zinc-900">
                            {channel.name}
                          </div>

                          <input
                            type="hidden"
                            name={`currency_${channel.id}`}
                            value={current?.currency ?? "EUR"}
                          />

                          <input
                            type="hidden"
                            name={`notes_${channel.id}`}
                            value={current?.notes ?? ""}
                          />
                        </td>

                        <td className="py-4 pr-4">
                          <div className="text-[10px] font-bold uppercase italic text-zinc-400">
                            {channel.type}
                          </div>
                        </td>

                        <td className="py-4 pr-4">
                          <input
                            name={`your_unit_price_${channel.id}`}
                            type="number"
                            step="0.01"
                            min="0"
                            defaultValue={valueForInput(
                              current?.your_unit_price
                            )}
                            className="w-32 rounded-xl border border-zinc-300 px-3 py-2 text-sm outline-none transition focus:border-zinc-500"
                          />
                        </td>

                        <td className="py-4 pr-4">
                          <input
                            name={`your_child_unit_price_${channel.id}`}
                            type="number"
                            step="0.01"
                            min="0"
                            defaultValue={valueForOptionalInput(
                              current?.your_child_unit_price
                            )}
                            className="w-32 rounded-xl border border-zinc-300 px-3 py-2 text-sm outline-none transition focus:border-zinc-500"
                            placeholder="Come adulto"
                          />
                        </td>

                        <td className="py-4 pr-4">
                          <input
                            name={`public_unit_price_${channel.id}`}
                            type="number"
                            step="0.01"
                            min="0"
                            defaultValue={valueForInput(
                              current?.public_unit_price
                            )}
                            className="w-32 rounded-xl border border-zinc-300 px-3 py-2 text-sm outline-none transition focus:border-zinc-500"
                          />
                        </td>

                        <td className="py-4 pr-4">
                          <input
                            name={`public_child_unit_price_${channel.id}`}
                            type="number"
                            step="0.01"
                            min="0"
                            defaultValue={valueForOptionalInput(
                              current?.public_child_unit_price
                            )}
                            className="w-32 rounded-xl border border-zinc-300 px-3 py-2 text-sm outline-none transition focus:border-zinc-500"
                            placeholder="Come adulto"
                          />
                        </td>

                        <td className="py-4 pr-4">
                          <input
                            name={`supplier_adult_unit_cost_${channel.id}`}
                            type="number"
                            step="0.01"
                            min="0"
                            defaultValue={valueForOptionalInput(
                              current?.supplier_adult_unit_cost
                            )}
                            className="w-32 rounded-xl border border-zinc-300 px-3 py-2 text-sm font-semibold outline-none transition focus:border-zinc-500"
                            placeholder={String(baseSupplierAdultCost)}
                          />
                          <div className="mt-1 text-[10px] text-zinc-400">
                            Vuoto = {formatCurrency(baseSupplierAdultCost)}
                          </div>
                        </td>

                        <td className="py-4 pr-4">
                          <input
                            name={`supplier_child_unit_cost_${channel.id}`}
                            type="number"
                            step="0.01"
                            min="0"
                            defaultValue={valueForOptionalInput(
                              current?.supplier_child_unit_cost
                            )}
                            className="w-32 rounded-xl border border-zinc-300 px-3 py-2 text-sm font-semibold outline-none transition focus:border-zinc-500"
                            placeholder="Come adulto"
                          />
                          <div className="mt-1 text-[10px] text-zinc-400">
                            Vuoto = costo adulto
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <p className="text-sm text-zinc-600">I prezzi adulto della tabella valgono in modalità fissa. In modalità a fasce si usano i tre importi della fascia. Le modifiche al listino non ricalcolano le prenotazioni esistenti.</p>
            {(channels ?? []).map(channel => <PriceTierEditor key={channel.id} channelId={channel.id} channelName={channel.name}
              mode={pricesMap.get(channel.id)?.pricing_mode ?? "fixed"}
              tiers={pricesMap.get(channel.id)?.price_tiers ?? []} isGroupPricing={experience.is_group_pricing === true} />)}

            <div className="flex justify-end border-t border-zinc-100 pt-6">
              <button
                type="submit"
                className="rounded-xl bg-zinc-900 px-8 py-3 text-sm font-medium text-white shadow-sm transition hover:bg-zinc-700"
              >
                Salva prezzi canale
              </button>
            </div>
          </form>
        </SectionCard>
      </div>
    </AppShell>
  );
}
