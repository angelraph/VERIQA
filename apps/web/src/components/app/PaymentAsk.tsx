"use client";

import { useLang } from "@/lib/i18n";
import { Button } from "@/components/ui";

/// "Did you receive it?" for one payment a shop says it made. Shared by the
/// link a supplier opens and their page of everything they are owed.
export function PaymentAsk({ shop, amount, busy, onAnswer }: { shop: string; amount: string; busy: boolean; onAnswer: (received: boolean) => void }) {
  const { t } = useLang();
  return (
    <div className="mt-4 rounded-2xl bg-violet-50 p-4">
      <div className="font-semibold text-ink-900">{t("s.got").replace("{shop}", shop).replace("{amount}", amount)}</div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button loading={busy} onClick={() => onAnswer(true)}>
          {t("s.gotYes")}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => onAnswer(false)}>
          {t("s.gotNo")}
        </Button>
      </div>
    </div>
  );
}
