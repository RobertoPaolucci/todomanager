"use client";

import { useRouter } from "next/navigation";

type ReportFiltersProps = {
  years: string[];
  year: string;
  companies: { value: string; label: string }[];
  company: string;
};

export default function ReportFilters({ years, year, companies, company }: ReportFiltersProps) {
  const router = useRouter();
  function navigate(year: string, company: string) {
    router.push(`/report?${new URLSearchParams({ year, company })}`, { scroll: false });
  }

  const selectClass = "mt-1 block w-full rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-sm font-semibold text-zinc-900 shadow-sm";

  return (
    <div className="flex flex-col gap-3 sm:flex-row">
      <label className="text-xs font-bold text-zinc-600">
        Anno
        <select className={selectClass} value={year} onChange={(e) => navigate(e.target.value, company)}>
          {years.map((value) => <option key={value}>{value}</option>)}
        </select>
      </label>
      <label className="min-w-0 text-xs font-bold text-zinc-600">
        Azienda
        <select className={selectClass} value={company} onChange={(e) => navigate(year, e.target.value)}>
          {companies.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
    </div>
  );
}
