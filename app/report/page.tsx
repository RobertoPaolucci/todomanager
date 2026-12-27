export const dynamic = "force-dynamic";

import Sidebar from "@/components/Sidebar";
import SectionCard from "@/components/SectionCard";
import { getBookingHistoryIdentity } from "@/lib/bokun-booking-identity";
import { supabaseServer } from "@/lib/supabase-server";
import type { QueryData } from "@supabase/supabase-js";
import ReportFilters from "./ReportFilters";

const TODO_UNIT_ID = 2;
const FMDQ_UNIT_ID = 1;
const FMDQ_SUPPLIER_ID = 3;
const FMDQ_CHANNEL_ID = 6;

const companies = [
  { value: "all", label: "Tutte le aziende" },
  { value: "todointheworld", label: "ToDoInTheWorld" },
  { value: "fmdq", label: "Fattoria Madonna della Querce" },
  { value: "todo-no-fmdq", label: "ToDoInTheWorld senza Fattoria" },
];

const MONTHS = ["Gen", "Feb", "Mar", "Apr", "Mag", "Gio", "Lug", "Ago", "Set", "Ott", "Nov", "Dic"];

function formatEuro(value: number) {
  return new Intl.NumberFormat("it-IT", {
    style: "currency",
    currency: "EUR",
  }).format(value);
}

type PageProps = {
  searchParams: Promise<{
    year?: string;
    company?: string;
  }>;
};

export default async function ReportPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const currentYear = new Date().getFullYear().toString();
  const company = companies.find(({ value }) => value === params.company)?.value ?? "all";

  const pageSize = 1000;
  const bookingsQuery = () =>
    supabaseServer
      .from("bookings")
      .select("*, channels(name)")
      .order("id", { ascending: true });
  const allBookings: QueryData<ReturnType<typeof bookingsQuery>> = [];

  for (let from = 0; ; from += pageSize) {
    const { data, error } = await bookingsQuery().range(from, from + pageSize - 1);

    if (error) {
      console.error({ event: "report_bookings_read_failed", offset: from });
      return (
        <main className="min-h-screen bg-zinc-50 p-6">
          <div className="mx-auto grid max-w-7xl gap-6 lg:grid-cols-[260px_1fr]">
            <Sidebar />

            <div className="space-y-6 pb-10">
              <h1 className="text-3xl font-bold text-zinc-900">Dashboard Report</h1>
              <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
                Impossibile caricare le prenotazioni del Report. Ricarica la pagina per riprovare.
              </p>
            </div>
          </div>
        </main>
      );
    }

    allBookings.push(...data);
    if (data.length < pageSize) break;
  }

  const latestBookingByKey = new Map<string, (typeof allBookings)[number]>();

  for (const booking of allBookings) {
    const reference = String(booking.booking_reference || "").trim().toUpperCase();
    const key = booking.bokun_booking_reference
      ? getBookingHistoryIdentity(booking)
      : reference ? `ref:${reference}` : `id:${booking.id}`;
    const current = latestBookingByKey.get(key);

    if (!current || Number(booking.id) > Number(current.id)) {
      latestBookingByKey.set(key, booking);
    }
  }

  // Filter after deduplication so a cancelled latest version suppresses older versions.
  const validBookings = Array.from(latestBookingByKey.values()).filter(
    (booking) => !booking.is_cancelled
  );

  const availableYears = Array.from(
    new Set(
      validBookings
        .map((b) => (b.booking_date ? b.booking_date.substring(0, 4) : null))
        .filter(Boolean) as string[]
    )
  )
    .sort()
    .reverse();

  if (!availableYears.includes(currentYear)) {
    availableYears.unshift(currentYear);
  }

  const selectedYear = params.year && /^\d{4}$/.test(params.year) ? params.year : currentYear;
  if (!availableYears.includes(selectedYear)) availableYears.unshift(selectedYear);

  const companyBookings = validBookings.filter((booking) => {
    const unit = Number(booking.business_unit_id);
    switch (company) {
      case "todointheworld":
        return unit === TODO_UNIT_ID;
      case "fmdq":
        return unit === FMDQ_UNIT_ID;
      case "todo-no-fmdq":
        return unit === TODO_UNIT_ID &&
          Number(booking.supplier_id) !== FMDQ_SUPPLIER_ID &&
          Number(booking.channel_id) !== FMDQ_CHANNEL_ID;
      default:
        return true;
    }
  });

  const chartYears = Array.from(
    new Set(
      validBookings
        .map((b) => (b.booking_date ? b.booking_date.substring(0, 4) : null))
        .filter((y) => y && Number(y) >= 2025) as string[]
    )
  ).sort();

  const displayChartYears = chartYears.length > 0 ? chartYears : ["2025", "2026"];
  const yearColors = ["bg-zinc-300", "bg-blue-500", "bg-emerald-500", "bg-amber-500"];

  const chartData = MONTHS.map((monthName, monthIndex) => {
    const monthData: { month: string } & Record<`count_${string}` | `pax_${string}`, number> = { month: monthName };
    const monthStr = String(monthIndex + 1).padStart(2, "0");

    displayChartYears.forEach((year) => {
      const monthYearBookings = companyBookings.filter((b) =>
        b.booking_date?.startsWith(`${year}-${monthStr}`)
      );
      const count = monthYearBookings.length;
      const pax = monthYearBookings.reduce(
        (sum, b) => sum + Number(b.total_people || 0),
        0
      );
      monthData[`count_${year}`] = count;
      monthData[`pax_${year}`] = pax;
    });

    return monthData;
  });

  const maxCount = Math.max(
    ...chartData.flatMap((d) => displayChartYears.map((y) => d[`count_${y}`])),
    1
  );
  const maxPax = Math.max(
    ...chartData.flatMap((d) => displayChartYears.map((y) => d[`pax_${y}`])),
    1
  );

  const yearBookings = companyBookings.filter((b) => b.booking_date?.startsWith(selectedYear));

  let totalRevenue = 0;
  let totalToYou = 0;
  let totalSupplierCost = 0;
  let totalMargin = 0;
  let totalPax = 0;

  const channelsMap = new Map<string, { name: string; count: number; revenue: number; pax: number }>();
  const experiencesMap: Record<string, { count: number; revenue: number; pax: number }> = {};

  yearBookings.forEach((b) => {
    const revenue = Number(b.total_customer || 0);
    const net = Number(b.total_to_you || 0);
    const margin = Number(b.margin_total || 0);
    const pax = Number(b.total_people || 0);

    totalRevenue += revenue;
    totalToYou += net;
    totalSupplierCost += Number(b.total_supplier_cost || 0);
    totalMargin += margin;
    totalPax += pax;

    const channelId = Number(b.channel_id);
    const source = (b.booking_source || "").trim().replace(/\s+/g, " ");
    const hasChannelId = Number.isSafeInteger(channelId) && channelId > 0;
    const channelKey = hasChannelId ? `id:${channelId}` : `name:${source.toLowerCase()}`;
    const channel = Array.isArray(b.channels) ? b.channels[0] : b.channels;
    const channelStats = channelsMap.get(channelKey) ?? {
      name: channel?.name || source || "Sconosciuto",
      count: 0,
      revenue: 0,
      pax: 0,
    };
    channelStats.count += 1;
    channelStats.revenue += revenue;
    channelStats.pax += pax;
    channelsMap.set(channelKey, channelStats);

    const expName = b.experience_name || "Esperienza rimossa";
    if (!experiencesMap[expName]) experiencesMap[expName] = { count: 0, revenue: 0, pax: 0 };
    experiencesMap[expName].count += 1;
    experiencesMap[expName].revenue += revenue;
    experiencesMap[expName].pax += pax;
  });

  const topChannels = Array.from(channelsMap.entries())
    .sort((a, b) => b[1].revenue - a[1].revenue)
    .slice(0, 5);

  const topExperiences = Object.entries(experiencesMap)
    .sort((a, b) => b[1].pax - a[1].pax)
    .slice(0, 5);

  const marginPercentage = totalToYou === 0
    ? "—"
    : (totalMargin / totalToYou).toLocaleString("it-IT", {
        style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1,
      });
  const negative = totalMargin < 0;
  const secondaryStats = [
    { label: "Valore al pubblico", value: formatEuro(totalRevenue),
      note: "Importo al pubblico registrato. Può non essere valorizzato per alcuni partner." },
    { label: "Costi fornitori", value: formatEuro(totalSupplierCost) },
    { label: "Partecipanti totali", value: totalPax.toLocaleString("it-IT"),
      note: "Comprende partecipanti paganti e non paganti." },
    { label: "Numero prenotazioni", value: yearBookings.length.toLocaleString("it-IT") },
  ];

  return (
    <main className="min-h-screen bg-zinc-50 p-3 sm:p-6">
      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
        <Sidebar />

        <div className="min-w-0 space-y-6 pb-10">
          <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
            <div>
              <h1 className="text-3xl font-bold text-zinc-900">Dashboard Report</h1>
              <p className="mt-1 text-sm text-zinc-500">Analisi e statistiche delle tue prenotazioni</p>
            </div>
            <ReportFilters years={availableYears} year={selectedYear} companies={companies} company={company} />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <section className="rounded-2xl border border-blue-200 bg-blue-50 p-5 text-blue-700 shadow-sm md:p-6">
              <h2 className="text-sm font-bold uppercase tracking-wide">Ricavi spettanti – {selectedYear}</h2>
              <p className="my-3 text-3xl font-black tracking-tight md:text-4xl xl:text-5xl">{formatEuro(totalToYou)}</p>
              <p className="text-sm text-zinc-600">Ricavi al netto delle commissioni dei canali di vendita, prima dei costi dei fornitori.</p>
            </section>

            <section className={`rounded-2xl border p-5 shadow-sm md:p-6 ${negative
              ? "border-red-200 bg-red-50 text-red-700"
              : "border-green-200 bg-green-50 text-green-700"}`}>
              <h2 className="text-sm font-bold uppercase tracking-wide">Margine su fornitori – {selectedYear}</h2>
              <div className="my-3 flex flex-wrap items-center gap-2">
                <p className="text-3xl font-black tracking-tight md:text-4xl xl:text-5xl">{formatEuro(totalMargin)}</p>
                <span className="rounded-lg bg-white/80 px-2 py-1 text-xl font-bold">
                  <span className="sr-only">Marginalità </span>{marginPercentage}
                </span>
              </div>
              <p className="text-sm text-zinc-600">Ricavi spettanti meno i costi dei fornitori.</p>
            </section>
          </div>

          <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2 xl:grid-cols-4">
            {secondaryStats.map(({ label, value, note }) => (
              <section key={label} className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm">
                <h2 className="text-xs font-bold uppercase tracking-wide text-zinc-500">{label}</h2>
                <p className="mt-2 text-xl font-bold text-zinc-900 sm:text-2xl">{value}</p>
                {note && <p className="mt-2 text-xs text-zinc-500">{note}</p>}
              </section>
            ))}
          </div>

          <div className="mt-8 flex flex-wrap items-center gap-3 justify-between rounded-xl bg-zinc-900 p-4 text-white shadow-sm">
            <div>
              <h2 className="font-bold">Analisi Comparativa Anno su Anno</h2>
              <p className="text-xs text-zinc-400">
                Confronto mensile dal 2025 per data dell’esperienza, comprese le prenotazioni future.
                Le presenze effettive possono differire.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-4 rounded-lg bg-zinc-800 px-3 py-1.5">
              {displayChartYears.map((year, i) => (
                <div key={year} className="flex items-center gap-2">
                  <div className={`h-3 w-3 rounded-full ${yearColors[i % yearColors.length]}`}></div>
                  <span className="text-xs font-bold text-zinc-300">{year}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            <SectionCard title="Numero di Prenotazioni">
              <div className="pb-8 pt-6">
                <div className="flex h-56 gap-2">
                  <div className="flex w-8 shrink-0 flex-col justify-between pb-px text-right text-[10px] font-bold text-zinc-400">
                    <span className="leading-none">{maxCount}</span>
                    <span className="leading-none">{Math.round(maxCount * 0.666)}</span>
                    <span className="leading-none">{Math.round(maxCount * 0.333)}</span>
                    <span className="translate-y-1 leading-none">0</span>
                  </div>

                  <div className="relative flex flex-1 items-end gap-1 border-b border-zinc-200 sm:gap-2">
                    <div className="pointer-events-none absolute inset-0 flex flex-col justify-between">
                      <div className="h-px w-full bg-zinc-200"></div>
                      <div className="h-px w-full bg-zinc-200"></div>
                      <div className="h-px w-full bg-zinc-200"></div>
                      <div className="h-px w-full bg-transparent"></div>
                    </div>

                    {chartData.map((data, idx) => (
                      <div key={idx} className="group relative flex h-full flex-1 flex-col justify-end">
                        <div className="z-10 flex h-full w-full items-end justify-center gap-0.5">
                          {displayChartYears.map((year, i) => {
                            const val = data[`count_${year}`];
                            const heightPct = (val / maxCount) * 100;
                            return (
                              <div
                                key={year}
                                className={`relative flex w-full max-w-[12px] justify-center rounded-t-sm transition-all duration-500 hover:opacity-80 ${yearColors[i % yearColors.length]}`}
                                style={{ height: `${heightPct}%`, minHeight: val > 0 ? "4px" : "0" }}
                              >
                                <div className="pointer-events-none absolute -top-8 z-20 whitespace-nowrap rounded bg-zinc-900 px-2 py-1 text-[10px] font-bold text-white opacity-0 transition-opacity group-hover:opacity-100">
                                  {year}: {val}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        <div className="absolute -bottom-6 left-1/2 -translate-x-1/2 text-[10px] font-bold uppercase text-zinc-400">
                          {data.month}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </SectionCard>

            <SectionCard title="Partecipanti per mese">
              <div className="pb-8 pt-6">
                <div className="flex h-56 gap-2">
                  <div className="flex w-8 shrink-0 flex-col justify-between pb-px text-right text-[10px] font-bold text-zinc-400">
                    <span className="leading-none">{maxPax}</span>
                    <span className="leading-none">{Math.round(maxPax * 0.666)}</span>
                    <span className="leading-none">{Math.round(maxPax * 0.333)}</span>
                    <span className="translate-y-1 leading-none">0</span>
                  </div>

                  <div className="relative flex flex-1 items-end gap-1 border-b border-zinc-200 sm:gap-2">
                    <div className="pointer-events-none absolute inset-0 flex flex-col justify-between">
                      <div className="h-px w-full bg-zinc-200"></div>
                      <div className="h-px w-full bg-zinc-200"></div>
                      <div className="h-px w-full bg-zinc-200"></div>
                      <div className="h-px w-full bg-transparent"></div>
                    </div>

                    {chartData.map((data, idx) => (
                      <div key={idx} className="group relative flex h-full flex-1 flex-col justify-end">
                        <div className="z-10 flex h-full w-full items-end justify-center gap-0.5">
                          {displayChartYears.map((year, i) => {
                            const val = data[`pax_${year}`];
                            const heightPct = (val / maxPax) * 100;
                            return (
                              <div
                                key={year}
                                className={`relative flex w-full max-w-[12px] justify-center rounded-t-sm transition-all duration-500 hover:opacity-80 ${yearColors[i % yearColors.length]}`}
                                style={{ height: `${heightPct}%`, minHeight: val > 0 ? "4px" : "0" }}
                              >
                                <div className="pointer-events-none absolute -top-8 z-20 whitespace-nowrap rounded bg-zinc-900 px-2 py-1 text-[10px] font-bold text-white opacity-0 transition-opacity group-hover:opacity-100">
                                  {year}: {val} pax
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        <div className="absolute -bottom-6 left-1/2 -translate-x-1/2 text-[10px] font-bold uppercase text-zinc-400">
                          {data.month}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </SectionCard>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-2">
            <SectionCard title={`🏆 Top canali per valore al pubblico – ${selectedYear}`}>
              <div className="mt-2 space-y-5">
                {topChannels.map(([key, stats], index) => {
                  const percentage = totalRevenue > 0 ? (stats.revenue / totalRevenue) * 100 : 0;
                  return (
                    <div key={key} className="relative">
                      <div className="mb-1 flex items-end justify-between">
                        <span className="flex items-center gap-2 text-sm font-bold text-zinc-800">
                          <span className="text-zinc-400">#{index + 1}</span> {stats.name}
                        </span>
                        <span className="text-sm font-black text-zinc-900">{formatEuro(stats.revenue)}</span>
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-zinc-100">
                        <div
                          className="h-2.5 rounded-full bg-blue-500"
                          style={{ width: `${percentage}%` }}
                        ></div>
                      </div>
                      <div className="mt-1 flex justify-between">
                        <span className="text-[10px] font-medium text-zinc-500">
                          {stats.count} prenotazioni
                        </span>
                        <span className="text-[10px] font-medium text-zinc-500">
                          {percentage.toFixed(1)}% del totale
                        </span>
                      </div>
                    </div>
                  );
                })}
                {topChannels.length === 0 && (
                  <p className="text-sm italic text-zinc-400">Nessun dato per questo anno.</p>
                )}
              </div>
            </SectionCard>

            <SectionCard title={`🎯 Esperienze per numero di partecipanti – ${selectedYear}`}>
              <div className="mt-2 space-y-4">
                {topExperiences.map(([name, stats], index) => (
                  <div
                    key={name}
                    className="flex items-center gap-4 rounded-xl border border-zinc-100 bg-zinc-50/50 p-3 transition hover:bg-zinc-50"
                  >
                    <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-amber-100 text-sm font-black text-amber-700">
                      {index + 1}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-bold text-zinc-800">{name}</p>
                      <p className="mt-0.5 text-[11px] text-zinc-500">{stats.count} prenotazioni</p>
                    </div>
                    <div className="text-right">
                      <p className="text-lg font-black text-zinc-900">{stats.pax}</p>
                      <p className="text-[10px] font-bold uppercase text-zinc-400">Partecipanti</p>
                    </div>
                  </div>
                ))}
                {topExperiences.length === 0 && (
                  <p className="text-sm italic text-zinc-400">Nessun dato per questo anno.</p>
                )}
              </div>
            </SectionCard>
          </div>
        </div>
      </div>
    </main>
  );
}
