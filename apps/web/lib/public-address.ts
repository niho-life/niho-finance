import { BlockList, isIP } from "node:net";
const privateV4 = new BlockList();
privateV4.addSubnet("10.0.0.0", 8);
privateV4.addSubnet("172.16.0.0", 12);
privateV4.addSubnet("192.168.0.0", 16);
const privateV6 = new BlockList();
privateV6.addSubnet("fc00::", 7, "ipv6");

const blocked = new BlockList();
for (const range of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
  "168.63.129.16/32",
]) {
  const [address, prefix] = range.split("/");
  blocked.addSubnet(address!, Number(prefix), "ipv4");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
blocked.addSubnet("fd00:ec2::", 64, "ipv6");
blocked.addSubnet("2001::", 23, "ipv6");
blocked.addSubnet("2001:db8::", 32, "ipv6");
blocked.addSubnet("2002::", 16, "ipv6");
blocked.addSubnet("3fff::", 20, "ipv6");

export function allowedAddress(
  { address, family }: { address: string; family: number },
  allowPrivate: boolean,
) {
  if (isIP(address) !== family || address.includes("%")) return false;
  if (family === 4)
    return (allowPrivate && privateV4.check(address, "ipv4")) || !blocked.check(address, "ipv4");
  return (
    family === 6 &&
    !blocked.check(address, "ipv6") &&
    (globalV6.check(address, "ipv6") || (allowPrivate && privateV6.check(address, "ipv6")))
  );
}

export function publicAddress(candidate: { address: string; family: number }) {
  return allowedAddress(candidate, false);
}
