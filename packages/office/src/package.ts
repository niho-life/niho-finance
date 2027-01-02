import { escape, R, REL } from "./xml";
import { pack } from "./zip";

export function officePackage(main: string, type: string) {
  const files = new Map<string, Uint8Array>();
  const types: string[] = [];
  const links: string[] = [];
  let metadata = "";
  const set = (path: string, xml: string) => files.set(path, new TextEncoder().encode(xml));
  const folder = main.slice(0, main.indexOf("/") + 1);
  function part(path: string, mime: string, xml: string) {
    types.push(
      `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${mime}+xml"/>`,
    );
    set(path, xml);
  }
  function link(type: string, target: string, external = false) {
    const id = "rId" + (links.length + 1);
    links.push(
      `<Relationship Id="${id}" Type="${R}/${type}" Target="${escape(target)}"${external ? ' TargetMode="External"' : ""}/>`,
    );
    return id;
  }
  return {
    part,
    link,
    files,
    title(value: string) {
      metadata =
        '<Relationship Id="core" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>';
      types.push(
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
      );
      set(
        "docProps/core.xml",
        `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escape(value)}</dc:title></cp:coreProperties>`,
      );
    },
    finish(xml: string) {
      part(main, type + ".main", xml);
      set(
        "_rels/.rels",
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="${main}"/>${metadata}</Relationships>`,
      );
      set(
        folder + "_rels/" + main.slice(folder.length) + ".rels",
        `<Relationships xmlns="${REL}">${links.join("")}</Relationships>`,
      );
      set(
        "[Content_Types].xml",
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="webp" ContentType="image/webp"/>${types.join("")}</Types>`,
      );
      return pack(files);
    },
  };
}
