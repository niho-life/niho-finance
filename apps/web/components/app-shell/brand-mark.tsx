import Image from "next/image";

export function BrandMark() {
  return (
    <Image
      src="/icons/icon.svg"
      alt=""
      aria-hidden="true"
      width={26}
      height={26}
      className="shrink-0"
      unoptimized
    />
  );
}
