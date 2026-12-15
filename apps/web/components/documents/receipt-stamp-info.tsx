import { InfoButton } from "@/components/ui/info-button";

export function ReceiptStampInfo() {
  return (
    <InfoButton label="領収書の収入印紙">
      紙で交付する売上代金の領収書は、税抜5万円以上の場合に収入印紙を確認してください。
      電子交付や、クレジットカード払いと記載した領収書は対象外です。
    </InfoButton>
  );
}
