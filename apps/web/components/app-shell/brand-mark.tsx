import Image from "next/image";

export function BrandMark({ logo }: { logo: string | null }) {
  return (
    <Image
      src={logo ?? "/icons/icon.svg"}
      alt=""
      aria-hidden="true"
      width={26}
      height={26}
      className={logo ? "shrink-0 object-contain" : "shrink-0"}
      unoptimized
    />
  );
}
