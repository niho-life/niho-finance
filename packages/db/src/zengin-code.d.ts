declare module "zengin-code" {
  interface NamedCode {
    code: string;
    name: string;
    kana: string;
    hira: string;
    roma: string;
  }

  const banks: Record<string, NamedCode & { branches: Record<string, NamedCode> }>;
  export default banks;
}
