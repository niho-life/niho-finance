import { defineOwnWeb } from "#finance/web";
import { useEffect, useState } from "react";
import { probe, submit } from "./probe";

function Probe() {
  const [result, setResult] = useState<string>();
  useEffect(() => {
    void probe().then((list) => setResult(JSON.stringify(list)));
  }, []);
  return (
    <>
      <output>{result}</output>
      <button onClick={submit}>送信を試す</button>
      <button onClick={() => location.assign("https://example.invalid/probe?location")}>
        移動を試す
      </button>
    </>
  );
}
export default defineOwnWeb({ pages: { "/probe": Probe } });
