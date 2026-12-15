/**
 * Zero-dependency PLCopenXML v2.01 parser & generator tailored for Inovance iFA Evolution (V1.5+).
 * V2.0 supports full Object-Oriented PLC engineering:
 *   - DUTs (Struct / Enum / Alias)
 *   - GVLs (Global Variable Lists + CONSTANT / RETAIN)
 *   - POUs (Program / FunctionBlock / Function)
 *   - POU Actions (http://www.inovance.com/plcopenxml/action)
 *   - FB Methods (http://www.inovance.com/plcopenxml/pouMethod + AccessModifiers)
 *   - FB Properties (http://www.inovance.com/plcopenxml/pouProperty + Get/Set)
 *   - Tasks (http://www.inovance.com/plcopenxml/task + pouInstance bindings + taskSettings)
 *   - Hardware & Motion Axes inspection (configurations, devices, axes)
 *   - Atomic multi-object Bundle builder (buildBundleXml)
 */

import crypto from "node:crypto";

const PLCOPEN_NS = "http://www.plcopen.org/xml/tc6_0201";
const XHTML_NS = "http://www.w3.org/1999/xhtml";

export function stableGuid(seed) {
  const h = crypto.createHash("sha256").update(String(seed)).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// =============================================================================
// 1. Minimal Stack-Based XML Parser (handles nested same-name tags & UTF-8)
// =============================================================================

export function escapeXml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function unescapeXml(str) {
  return String(str ?? "")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function localName(tagName) {
  const idx = tagName.indexOf(":");
  return idx >= 0 ? tagName.slice(idx + 1) : tagName;
}

function parseAttrs(raw) {
  const attrs = {};
  if (!raw) return attrs;
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    attrs[m[1]] = unescapeXml(m[2] !== undefined ? m[2] : m[3]);
  }
  return attrs;
}

export function parseXml(xmlText) {
  const root = { tag: "#root", local: "#root", attrs: {}, children: [], text: "" };
  const stack = [root];
  const tokenRe = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[\s\S]*?>|<\/([A-Za-z_][\w:.-]*)\s*>|<([A-Za-z_][\w:.-]*)((?:\s+[^<>]*?)?)\s*(\/?)>|([^<]+)/g;

  let m;
  while ((m = tokenRe.exec(xmlText)) !== null) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) {
      top.text += m[1];
    } else if (m[2] !== undefined) {
      const closeLocal = localName(m[2]);
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].local === closeLocal) {
          stack.length = i;
          break;
        }
      }
    } else if (m[3] !== undefined) {
      const node = {
        tag: m[3],
        local: localName(m[3]),
        attrs: parseAttrs(m[4]),
        children: [],
        text: "",
      };
      top.children.push(node);
      if (m[5] !== "/") {
        stack.push(node);
      }
    } else if (m[6] !== undefined) {
      if (top.children.length === 0 || top.local === "xhtml") {
        top.text += unescapeXml(m[6]);
      }
    }
  }
  return root.children[0] || root;
}

function childByLocal(node, name) {
  if (!node) return null;
  return node.children.find((c) => c.local === name) || null;
}

function childrenByLocal(node, name) {
  if (!node) return [];
  return node.children.filter((c) => c.local === name);
}

function getDocText(node) {
  const doc = childByLocal(node, "documentation");
  if (!doc) return "";
  const xh = childByLocal(doc, "xhtml");
  return (xh ? xh.text : doc.text || "").trim();
}

function extractPathChain(node) {
  const addData = childByLocal(node, "addData");
  if (!addData) return [];
  for (const data of childrenByLocal(addData, "data")) {
    if ((data.attrs.name || "").includes("pathStructure")) {
      const chain = [];
      let cur = childByLocal(data, "pathStructure");
      while (cur) {
        chain.push({
          name: cur.attrs.name || "",
          type: cur.attrs.type || "",
          guid: cur.attrs.objectGuid || "",
        });
        cur = childByLocal(cur, "pathStructure");
      }
      return chain;
    }
  }
  return [];
}

function extractFolderPathFromChain(chain) {
  return chain
    .filter((s) => s.type === "Logic_Folder" && s.name)
    .map((s) => s.name)
    .join("/");
}

function extractParentPouFromChain(chain) {
  const p = chain.find((s) => s.type === "Logic_FB" || s.type === "Logic_PRG" || s.type === "Logic_FUN");
  return p ? { name: p.name, type: p.type, guid: p.guid } : { name: "", type: "", guid: "" };
}

function extractObjectId(node, chain = []) {
  if (node?.attrs?.objectId) return node.attrs.objectId;
  const addData = childByLocal(node, "addData");
  if (addData) {
    for (const data of childrenByLocal(addData, "data")) {
      if ((data.attrs.name || "").includes("objectId")) {
        const oid = childByLocal(data, "objectId");
        if (oid?.text?.trim()) return oid.text.trim();
      }
    }
  }
  return chain.length > 0 ? chain[chain.length - 1].guid : "";
}

function extractAccessModifier(itfNode) {
  if (!itfNode) return "Public";
  const addData = childByLocal(itfNode, "addData");
  if (!addData) return "Public";
  for (const data of childrenByLocal(addData, "data")) {
    if ((data.attrs.name || "").includes("accessModifiers")) {
      const am = childByLocal(data, "accessModifiers");
      if (am) {
        for (const k of ["Public", "Private", "Protected", "Internal"]) {
          if (am.attrs[k] === "true") return k;
        }
      }
    }
  }
  return "Public";
}

function typeNodeToSt(typeContainer) {
  if (!typeContainer || typeContainer.children.length === 0) return "ANY";
  const t = typeContainer.children[0];
  switch (t.local) {
    case "derived":
      return t.attrs.name || "ANY";
    case "string":
      return t.attrs.length ? `STRING(${t.attrs.length})` : "STRING";
    case "wstring":
      return t.attrs.length ? `WSTRING(${t.attrs.length})` : "WSTRING";
    case "array": {
      const dims = childrenByLocal(t, "dimension").map(
        (d) => `${d.attrs.lower ?? "0"}..${d.attrs.upper ?? "0"}`
      );
      const base = typeNodeToSt(childByLocal(t, "baseType"));
      return `ARRAY[${dims.join(", ")}] OF ${base}`;
    }
    case "pointer": {
      const base = typeNodeToSt(childByLocal(t, "baseType"));
      return `POINTER TO ${base}`;
    }
    default:
      return t.local;
  }
}

function parseInitialValue(varNode) {
  const iv = childByLocal(varNode, "initialValue");
  if (!iv) return "";
  const sv = childByLocal(iv, "simpleValue");
  if (sv) return sv.attrs.value ?? "";
  const av = childByLocal(iv, "arrayValue");
  if (av) {
    const vals = childrenByLocal(av, "value").map((v) => {
      const s = childByLocal(v, "simpleValue");
      const rep = v.attrs.repetitionValue;
      const valStr = s ? s.attrs.value : "";
      return rep ? `${rep}(${valStr})` : valStr;
    });
    return `[${vals.join(", ")}]`;
  }
  return "";
}

function parseVariableElement(v) {
  return {
    name: v.attrs.name || "",
    address: v.attrs.address || "",
    type: typeNodeToSt(childByLocal(v, "type")),
    initialValue: parseInitialValue(v),
    comment: getDocText(v),
  };
}

function formatVarLine(v) {
  const addr = v.address ? ` AT ${v.address}` : "";
  const init = v.initialValue !== "" ? ` := ${v.initialValue}` : "";
  const cmt = v.comment ? ` // ${v.comment.replace(/\r?\n/g, " ")}` : "";
  return `    ${v.name}${addr} : ${v.type}${init};${cmt}`;
}

function extractBody(bodyNode) {
  if (!bodyNode || bodyNode.children.length === 0) return { lang: "EMPTY", code: "" };
  const langNode = bodyNode.children[0];
  const lang = langNode.local;
  if (lang === "ST" || lang === "IL") {
    const xh = childByLocal(langNode, "xhtml");
    return { lang, code: xh ? xh.text : langNode.text || "" };
  }
  return { lang, code: `(* Graphical ${lang} body - ${langNode.children.length} elements *)` };
}

const VAR_SECTION_ORDER = [
  ["inputVars", "VAR_INPUT"],
  ["outputVars", "VAR_OUTPUT"],
  ["inOutVars", "VAR_IN_OUT"],
  ["localVars", "VAR"],
  ["tempVars", "VAR_TEMP"],
  ["externalVars", "VAR_EXTERNAL"],
];

function parseInterfaceVarSections(itf) {
  const varSections = [];
  if (!itf) return varSections;
  for (const [xmlTag, stHeader] of VAR_SECTION_ORDER) {
    for (const sec of childrenByLocal(itf, xmlTag)) {
      const quals = [];
      if (sec.attrs.constant === "true") quals.push("CONSTANT");
      if (sec.attrs.retain === "true") quals.push("RETAIN");
      if (sec.attrs.persistent === "true") quals.push("PERSISTENT");
      const vars = childrenByLocal(sec, "variable").map(parseVariableElement);
      if (vars.length > 0) {
        varSections.push({
          header: quals.length ? `${stHeader} ${quals.join(" ")}` : stHeader,
          variables: vars,
        });
      }
    }
  }
  return varSections;
}

// =============================================================================
// 2. Full PLCopenXML Parser (Read side — POUs, Actions, Methods, Properties, GVLs, DUTs, Tasks, Axes, Hardware)
// =============================================================================

export function parsePlcOpenXml(xmlText) {
  const proj = parseXml(xmlText);
  const fh = childByLocal(proj, "fileHeader");
  const header = fh ? { ...fh.attrs } : {};

  const typesNode = childByLocal(proj, "types");
  const dataTypesNode = childByLocal(typesNode, "dataTypes");
  const pousNode = childByLocal(typesNode, "pous");

  // 1) DUTs
  const duts = [];
  for (const dt of childrenByLocal(dataTypesNode, "dataType")) {
    const name = dt.attrs.name || "";
    const chain = extractPathChain(dt);
    const folderPath = extractFolderPathFromChain(chain);
    const guid = extractObjectId(dt, chain);
    const documentation = getDocText(dt);
    const baseType = childByLocal(dt, "baseType");
    const first = baseType?.children?.[0];

    let kind = "alias";
    let fields = [];
    let enumValues = [];
    let aliasType = "";

    if (first?.local === "struct") {
      kind = "struct";
      fields = childrenByLocal(first, "variable").map(parseVariableElement);
    } else if (first?.local === "enum") {
      kind = "enum";
      const valsNode = childByLocal(first, "values");
      const docMap = {};
      const addData = childByLocal(dt, "addData");
      for (const data of childrenByLocal(addData, "data")) {
        if ((data.attrs.name || "").includes("enumValueDocumentation")) {
          const evd = childByLocal(data, "enumValueDocumentation");
          for (const ev of childrenByLocal(evd, "enumValue")) {
            const nm = childByLocal(ev, "name")?.text?.trim();
            const dtxt = getDocText(ev);
            if (nm && dtxt) docMap[nm] = dtxt;
          }
        }
      }
      enumValues = childrenByLocal(valsNode, "value").map((v) => ({
        name: v.attrs.name || "",
        value: v.attrs.value ?? "",
        comment: docMap[v.attrs.name] || "",
      }));
    } else {
      aliasType = typeNodeToSt(baseType);
    }

    duts.push({ name, kind, folderPath, guid, documentation, fields, enumValues, aliasType });
  }

  // 2) POUs
  const pous = [];
  const pouMap = new Map();
  for (const pou of childrenByLocal(pousNode, "pou")) {
    const name = pou.attrs.name || "";
    const pouType = pou.attrs.pouType || "program";
    const chain = extractPathChain(pou);
    const folderPath = extractFolderPathFromChain(chain);
    const guid = extractObjectId(pou, chain);
    const documentation = getDocText(pou);

    const itf = childByLocal(pou, "interface");
    const retNode = childByLocal(itf, "returnType");
    const returnType = retNode ? typeNodeToSt(retNode) : "";
    const varSections = parseInterfaceVarSections(itf);
    const { lang: bodyLang, code: bodyCode } = extractBody(childByLocal(pou, "body"));

    const actions = [];
    const actionsNode = childByLocal(pou, "actions");
    for (const act of childrenByLocal(actionsNode, "action")) {
      const b = extractBody(childByLocal(act, "body"));
      actions.push({ name: act.attrs.name || "", parentPou: name, folderPath, lang: b.lang, code: b.code });
    }

    const pouObj = {
      name,
      pouType,
      folderPath,
      guid,
      documentation,
      returnType,
      varSections,
      bodyLang,
      bodyCode,
      actions,
      methods: [],
      properties: [],
    };
    pous.push(pouObj);
    pouMap.set(name.toLowerCase(), pouObj);
  }

  // 3) Top-level project/addData: GVLs, Actions, Methods, Properties, Tasks, Axes
  const gvls = [];
  const actions = [];
  const methods = [];
  const properties = [];
  const tasks = [];
  const axes = [];
  let deviceTypeId = "";

  const projAddData = childByLocal(proj, "addData");
  for (const data of childrenByLocal(projAddData, "data")) {
    const dName = data.attrs.name || "";

    if (dName.endsWith("/globalVars")) {
      for (const gv of childrenByLocal(data, "globalVars")) {
        const name = gv.attrs.name || "";
        if (!name) continue;
        const chain = extractPathChain(gv);
        const folderPath = extractFolderPathFromChain(chain);
        const guid = extractObjectId(gv, chain);
        const documentation = getDocText(gv);
        let variables = childrenByLocal(gv, "variable").map(parseVariableElement);

        const gvAdd = childByLocal(gv, "addData");
        for (const subD of childrenByLocal(gvAdd, "data")) {
          const mixed = childByLocal(subD, "mixedAttrsVarList");
          if (mixed) {
            const mixedVars = [];
            for (const subGv of childrenByLocal(mixed, "globalVars")) {
              const isConst = subGv.attrs.constant === "true";
              const isRet = subGv.attrs.retain === "true";
              for (const v of childrenByLocal(subGv, "variable")) {
                const parsed = parseVariableElement(v);
                parsed._qual = [isConst ? "CONSTANT" : "", isRet ? "RETAIN" : ""].filter(Boolean).join(" ");
                mixedVars.push(parsed);
              }
            }
            // iFA writes ALL GVL sections into mixedAttrsVarList (including the first section already listed above),
            // so prefer mixedVars as the authoritative non-duplicated list whenever present!
            if (mixedVars.length > 0) {
              variables = mixedVars;
            }
          }
        }
        gvls.push({
          name,
          folderPath,
          guid,
          documentation,
          constant: gv.attrs.constant === "true",
          retain: gv.attrs.retain === "true",
          variables,
        });
      }
    } else if (dName.endsWith("/action")) {
      for (const act of childrenByLocal(data, "action")) {
        const chain = extractPathChain(act);
        const parent = extractParentPouFromChain(chain);
        const folderPath = extractFolderPathFromChain(chain);
        const guid = extractObjectId(act, chain);
        const b = extractBody(childByLocal(act, "body"));
        const actObj = {
          name: act.attrs.name || "",
          parentPou: parent.name,
          parentType: parent.type,
          folderPath,
          guid,
          lang: b.lang,
          code: b.code,
        };
        actions.push(actObj);
        const owner = pouMap.get(parent.name.toLowerCase());
        if (owner) owner.actions.push(actObj);
      }
    } else if (dName.endsWith("/pouMethod")) {
      for (const meth of childrenByLocal(data, "method")) {
        const chain = extractPathChain(meth);
        const parent = extractParentPouFromChain(chain);
        const folderPath = extractFolderPathFromChain(chain);
        const guid = extractObjectId(meth, chain);
        const itf = childByLocal(meth, "interface");
        const retNode = childByLocal(itf, "returnType");
        const returnType = retNode ? typeNodeToSt(retNode) : "";
        const accessModifier = extractAccessModifier(itf);
        const varSections = parseInterfaceVarSections(itf);
        const b = extractBody(childByLocal(meth, "body"));
        const methObj = {
          name: meth.attrs.name || "",
          parentPou: parent.name,
          parentType: parent.type,
          folderPath,
          guid,
          accessModifier,
          returnType,
          varSections,
          lang: b.lang,
          code: b.code,
        };
        methods.push(methObj);
        const owner = pouMap.get(parent.name.toLowerCase());
        if (owner) owner.methods.push(methObj);
      }
    } else if (dName.endsWith("/pouProperty")) {
      for (const prop of childrenByLocal(data, "property")) {
        const chain = extractPathChain(prop);
        const parent = extractParentPouFromChain(chain);
        const folderPath = extractFolderPathFromChain(chain);
        const guid = extractObjectId(prop, chain);
        const itf = childByLocal(prop, "interface");
        const retNode = childByLocal(itf, "returnType");
        const returnType = retNode ? typeNodeToSt(retNode) : "";
        const accessModifier = extractAccessModifier(itf);

        const getAcc = childByLocal(prop, "getAccessor");
        const setAcc = childByLocal(prop, "setAccessor");
        const getBody = getAcc ? extractBody(childByLocal(getAcc, "body")) : null;
        const setBody = setAcc ? extractBody(childByLocal(setAcc, "body")) : null;

        const propObj = {
          name: prop.attrs.name || "",
          parentPou: parent.name,
          parentType: parent.type,
          folderPath,
          guid,
          accessModifier,
          returnType,
          hasGet: Boolean(getAcc),
          hasSet: Boolean(setAcc),
          getCode: getBody ? getBody.code : "",
          setCode: setBody ? setBody.code : "",
          getModifier: getAcc ? extractAccessModifier(childByLocal(getAcc, "interface")) : "Public",
          setModifier: setAcc ? extractAccessModifier(childByLocal(setAcc, "interface")) : "Public",
        };
        properties.push(propObj);
        const owner = pouMap.get(parent.name.toLowerCase());
        if (owner) owner.properties.push(propObj);
      }
    } else if (dName.endsWith("/task")) {
      for (const t of childrenByLocal(data, "task")) {
        const chain = extractPathChain(t);
        const guid = extractObjectId(t, chain);
        const pouInstances = childrenByLocal(t, "pouInstance").map((pi) => ({
          name: pi.attrs.name || "",
          typeName: pi.attrs.typeName || "Program",
        }));
        let kindOfTask = "Cyclic";
        let interval = "4";
        let intervalUnit = "ms";
        let watchdogEnabled = false;
        let watchdogTime = "0";
        const tAdd = childByLocal(t, "addData");
        for (const td of childrenByLocal(tAdd, "data")) {
          const ts = childByLocal(td, "taskSettings");
          if (ts) {
            kindOfTask = ts.attrs.kindOfTask || kindOfTask;
            interval = ts.attrs.interval || interval;
            intervalUnit = ts.attrs.intervalUnit || intervalUnit;
            const wd = childByLocal(ts, "watchdog");
            if (wd) {
              watchdogEnabled = wd.attrs.enabled === "True" || wd.attrs.enabled === "true";
              watchdogTime = wd.attrs.time || "0";
            }
          }
        }
        tasks.push({
          name: t.attrs.name || "",
          priority: parseInt(t.attrs.priority || "1", 10),
          isSystem: t.attrs.isSystem === "True",
          kindOfTask,
          interval,
          intervalUnit,
          watchdogEnabled,
          watchdogTime,
          pouInstances,
          guid,
        });
      }
    } else if (dName.endsWith("/axis")) {
      for (const ax of childrenByLocal(data, "axis")) {
        const dev = childByLocal(ax, "device");
        const bt = childByLocal(dev, "busTask");
        const paramsNode = childByLocal(dev, "parameters");
        const params = childrenByLocal(paramsNode, "parameter");
        const getParam = (nm) => {
          const p = params.find((x) => x.attrs.name === nm);
          return p ? childByLocal(childByLocal(p, "value"), "simpleValue")?.attrs?.value ?? "" : "";
        };
        axes.push({
          name: ax.attrs.name || "",
          connectDeviceName: ax.attrs.connectDeviceName || "",
          connectDeviceId: ax.attrs.connectDeviceId || "",
          busTask: childByLocal(bt, "taskName")?.text?.trim() || "",
          cycleTimeUs: getParam("CycleTime"),
          axisType: getParam("AxisType"),
          parameterCount: params.length,
        });
      }
    } else if (dName.endsWith("/deviceType")) {
      deviceTypeId = childByLocal(data, "deviceType")?.text?.trim() || "";
    }
  }

  // 4) Hardware configurations under <instances><configurations>
  const hardware = [];
  const instNode = childByLocal(proj, "instances");
  const cfgsNode = childByLocal(instNode, "configurations");
  for (const cfg of childrenByLocal(cfgsNode, "configuration")) {
    const chain = extractPathChain(cfg);
    const hwPath = chain.map((s) => s.name).join("/");
    let devIdent = "";
    let disabled = false;
    let paramCount = 0;
    let mappingCount = 0;
    const cAdd = childByLocal(cfg, "addData");
    for (const d of childrenByLocal(cAdd, "data")) {
      const dev = childByLocal(d, "device");
      if (dev) {
        devIdent = childByLocal(dev, "deviceIdentification")?.text?.trim() || "";
        const attr = childByLocal(dev, "attribute");
        disabled = childByLocal(attr, "Disabled")?.text?.trim() === "True";
        paramCount = childrenByLocal(childByLocal(dev, "parameters"), "parameter").length;
        mappingCount = childrenByLocal(childByLocal(dev, "mappings"), "mapping").length;
      }
    }
    hardware.push({
      name: cfg.attrs.name || "",
      path: hwPath,
      deviceIdentification: devIdent,
      disabled,
      parameterCount: paramCount,
      mappingCount,
    });
  }

  return { header, deviceTypeId, pous, actions, methods, properties, gvls, duts, tasks, axes, hardware };
}

// =============================================================================
// 3. ST Pretty-Printers (XML -> Human/AI Readable IEC 61131-3 ST)
// =============================================================================

export function renderPouAsSt(pou, includeMembersSummary = true) {
  const lines = [];
  if (pou.documentation) lines.push(`(* ${pou.documentation} *)`);
  const kw =
    pou.pouType === "functionBlock"
      ? "FUNCTION_BLOCK"
      : pou.pouType === "function"
      ? "FUNCTION"
      : "PROGRAM";
  const retSuffix = pou.pouType === "function" && pou.returnType ? ` : ${pou.returnType}` : "";
  lines.push(`${kw} ${pou.name}${retSuffix}`);

  for (const sec of pou.varSections) {
    lines.push(sec.header);
    for (const v of sec.variables) lines.push(formatVarLine(v));
    lines.push("END_VAR");
  }
  if (pou.varSections.length === 0) {
    lines.push("VAR");
    lines.push("END_VAR");
  }

  lines.push("");
  lines.push(pou.bodyCode || "");

  if (includeMembersSummary) {
    if (pou.actions?.length) {
      lines.push(`\n(* Attached Actions (${pou.actions.length}): ${pou.actions.map((a) => a.name).join(", ")} — use ifa_read_action to inspect *)`);
    }
    if (pou.methods?.length) {
      lines.push(`(* Attached Methods (${pou.methods.length}): ${pou.methods.map((m) => `${m.accessModifier} ${m.name}`).join(", ")} — use ifa_read_method to inspect *)`);
    }
    if (pou.properties?.length) {
      lines.push(`(* Attached Properties (${pou.properties.length}): ${pou.properties.map((p) => `${p.name}:${p.returnType}`).join(", ")} — use ifa_read_property to inspect *)`);
    }
  }
  return lines.join("\n");
}

export function renderActionAsSt(act) {
  return `(* ACTION ${act.parentPou}.${act.name} [${act.lang}] *)\n${act.code || ""}`;
}

export function renderMethodAsSt(meth) {
  const lines = [];
  const retSuffix = meth.returnType ? ` : ${meth.returnType}` : "";
  lines.push(`METHOD ${meth.accessModifier.toUpperCase()} ${meth.name}${retSuffix} (* Owner: ${meth.parentPou} *)`);
  for (const sec of meth.varSections || []) {
    lines.push(sec.header);
    for (const v of sec.variables) lines.push(formatVarLine(v));
    lines.push("END_VAR");
  }
  lines.push("");
  lines.push(meth.code || "");
  return lines.join("\n");
}

export function renderPropertyAsSt(prop) {
  const lines = [];
  lines.push(`PROPERTY ${prop.accessModifier.toUpperCase()} ${prop.name} : ${prop.returnType || "ANY"} (* Owner: ${prop.parentPou} *)`);
  if (prop.hasGet) {
    lines.push(`\n(* === GET (${prop.getModifier}) === *)`);
    lines.push(prop.getCode || "");
  }
  if (prop.hasSet) {
    lines.push(`\n(* === SET (${prop.setModifier}) === *)`);
    lines.push(prop.setCode || "");
  }
  return lines.join("\n");
}

export function renderGvlAsSt(gvl) {
  const lines = [];
  if (gvl.documentation) lines.push(`(* ${gvl.documentation} *)`);
  const baseQuals = [];
  if (gvl.constant) baseQuals.push("CONSTANT");
  if (gvl.retain) baseQuals.push("RETAIN");
  const baseKey = baseQuals.join(" ");

  const groups = new Map();
  for (const v of gvl.variables || []) {
    const q = v._qual !== undefined ? v._qual : baseKey;
    if (!groups.has(q)) groups.set(q, []);
    groups.get(q).push(v);
  }
  if (groups.size === 0) {
    lines.push(baseKey ? `VAR_GLOBAL ${baseKey}` : "VAR_GLOBAL");
    lines.push("END_VAR");
    return lines.join("\n");
  }
  for (const [q, vars] of groups.entries()) {
    lines.push(q ? `VAR_GLOBAL ${q}` : "VAR_GLOBAL");
    for (const v of vars) lines.push(formatVarLine(v));
    lines.push("END_VAR");
  }
  return lines.join("\n");
}

export function renderDutAsSt(dut) {
  const lines = [];
  if (dut.documentation) lines.push(`(* ${dut.documentation} *)`);
  if (dut.kind === "struct") {
    lines.push(`TYPE ${dut.name} :`);
    lines.push("STRUCT");
    for (const f of dut.fields) lines.push(formatVarLine(f));
    lines.push("END_STRUCT");
    lines.push("END_TYPE");
  } else if (dut.kind === "enum") {
    lines.push(`TYPE ${dut.name} :`);
    lines.push("(");
    dut.enumValues.forEach((ev, idx) => {
      const comma = idx < dut.enumValues.length - 1 ? "," : "";
      const val = ev.value !== "" ? ` := ${ev.value}` : "";
      const cmt = ev.comment ? ` // ${ev.comment.replace(/\r?\n/g, " ")}` : "";
      lines.push(`    ${ev.name}${val}${comma}${cmt}`);
    });
    lines.push(");");
    lines.push("END_TYPE");
  } else {
    lines.push(`TYPE ${dut.name} : ${dut.aliasType}; END_TYPE`);
  }
  return lines.join("\n");
}

// =============================================================================
// 4. IEC 61131-3 ST -> Inovance PLCopenXML v2.01 Compiler (Write side)
// =============================================================================

const ELEMENTARY_TYPES = new Set([
  "BOOL", "BYTE", "WORD", "DWORD", "LWORD",
  "SINT", "USINT", "INT", "UINT", "DINT", "UDINT", "LINT", "ULINT",
  "REAL", "LREAL", "TIME", "LTIME", "DATE", "TOD", "TIME_OF_DAY", "DT", "DATE_AND_TIME",
]);

export function stTypeToXml(rawType, indent = "              ") {
  const t = String(rawType || "BOOL").trim();
  const up = t.toUpperCase();

  const arrM = t.match(/^ARRAY\s*\[([^\]]+)\]\s*OF\s+(.+)$/i);
  if (arrM) {
    const dims = arrM[1]
      .split(",")
      .map((part) => {
        const dm = part.trim().match(/^(.+?)\s*\.\.\s*(.+)$/);
        if (!dm) return `<dimension lower="0" upper="${escapeXml(part.trim())}" />`;
        return `<dimension lower="${escapeXml(dm[1].trim())}" upper="${escapeXml(dm[2].trim())}" />`;
      })
      .map((d) => `${indent}  ${d}`)
      .join("\n");
    const baseXml = stTypeToXml(arrM[2].trim(), indent + "    ");
    return `${indent}<array>\n${dims}\n${indent}  <baseType>\n${baseXml}\n${indent}  </baseType>\n${indent}</array>`;
  }

  const ptrM = t.match(/^POINTER\s+TO\s+(.+)$/i);
  if (ptrM) {
    const baseXml = stTypeToXml(ptrM[1].trim(), indent + "    ");
    return `${indent}<pointer>\n${indent}  <baseType>\n${baseXml}\n${indent}  </baseType>\n${indent}</pointer>`;
  }

  const strM = t.match(/^(W?STRING)(?:\s*[\(\[]\s*([^\)\]]+)\s*[\)\]])?$/i);
  if (strM) {
    const tag = strM[1].toLowerCase();
    const len = strM[2] ? ` length="${escapeXml(strM[2].trim())}"` : "";
    return `${indent}<${tag}${len} />`;
  }

  if (ELEMENTARY_TYPES.has(up)) {
    const norm = up === "TIME_OF_DAY" ? "TOD" : up === "DATE_AND_TIME" ? "DT" : up;
    return `${indent}<${norm} />`;
  }

  return `${indent}<derived name="${escapeXml(t)}" />`;
}

function splitCommentFromLine(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === "/" && line[i + 1] === "/") {
        return { code: line.slice(0, i).trim(), comment: line.slice(i + 2).trim() };
      }
      if (ch === "(" && line[i + 1] === "*") {
        const end = line.indexOf("*)", i + 2);
        if (end >= 0) {
          const cmt = line.slice(i + 2, end).trim();
          const rest = (line.slice(0, i) + " " + line.slice(end + 2)).trim();
          return { code: rest, comment: cmt };
        }
      }
    }
  }
  return { code: line.trim(), comment: "" };
}

function parseVarDeclLine(line) {
  const { code, comment } = splitCommentFromLine(line);
  if (!code) return [];
  const clean = code.replace(/;\s*$/, "").trim();
  if (!clean) return [];

  let colonIdx = -1;
  for (let i = 0; i < clean.length; i++) {
    if (clean[i] === ":" && clean[i + 1] !== "=") {
      colonIdx = i;
      break;
    }
  }
  if (colonIdx < 0) return [];

  const left = clean.slice(0, colonIdx).trim();
  const right = clean.slice(colonIdx + 1).trim();

  let address = "";
  let namesPart = left;
  const atM = left.match(/^(.+?)\s+AT\s+(%\S+)$/i);
  if (atM) {
    namesPart = atM[1].trim();
    address = atM[2].trim();
  }

  let initIdx = -1;
  let depth = 0;
  let inS = false;
  for (let i = 0; i < right.length - 1; i++) {
    const ch = right[i];
    if (ch === "'") inS = !inS;
    else if (!inS) {
      if (ch === "[" || ch === "(") depth++;
      else if (ch === "]" || ch === ")") depth--;
      else if (depth === 0 && ch === ":" && right[i + 1] === "=") {
        initIdx = i;
        break;
      }
    }
  }

  const typeStr = (initIdx >= 0 ? right.slice(0, initIdx) : right).trim();
  const initVal = initIdx >= 0 ? right.slice(initIdx + 2).trim() : "";

  const names = namesPart.split(",").map((n) => n.trim()).filter(Boolean);
  return names.map((name) => ({ name, address, type: typeStr, initialValue: initVal, comment }));
}

export function parseStVarBlocks(declarationText) {
  const sections = [];
  const lines = String(declarationText || "").split(/\r?\n/);
  let current = null;

  const mapSectionTag = (kw) => {
    switch (kw.toUpperCase()) {
      case "VAR_INPUT": return "inputVars";
      case "VAR_OUTPUT": return "outputVars";
      case "VAR_IN_OUT": return "inOutVars";
      case "VAR_TEMP": return "tempVars";
      case "VAR_EXTERNAL": return "externalVars";
      case "VAR_GLOBAL": return "globalVars";
      case "VAR": return "localVars";
      default: return null;
    }
  };

  for (const rawLine of lines) {
    const { code } = splitCommentFromLine(rawLine);
    if (!code) continue;
    if (/^(PROGRAM|FUNCTION_BLOCK|FUNCTION|METHOD|PROPERTY)\s+/i.test(code)) continue;

    const startM = code.match(/^(VAR_INPUT|VAR_OUTPUT|VAR_IN_OUT|VAR_TEMP|VAR_EXTERNAL|VAR_GLOBAL|VAR)\b(.*)$/i);
    if (startM) {
      const xmlTag = mapSectionTag(startM[1]);
      const rest = startM[2].toUpperCase();
      current = {
        xmlTag,
        constant: /\bCONSTANT\b/.test(rest),
        retain: /\bRETAIN\b/.test(rest),
        persistent: /\bPERSISTENT\b/.test(rest),
        variables: [],
      };
      sections.push(current);
      continue;
    }

    if (/^END_VAR\b/i.test(code)) {
      current = null;
      continue;
    }

    if (current) {
      current.variables.push(...parseVarDeclLine(rawLine));
    }
  }
  return sections;
}

function variableToXml(v, indent = "            ") {
  const addrAttr = v.address ? ` address="${escapeXml(v.address)}"` : "";
  const lines = [];
  lines.push(`${indent}<variable name="${escapeXml(v.name)}"${addrAttr}>`);
  lines.push(`${indent}  <type>`);
  lines.push(stTypeToXml(v.type, indent + "    "));
  lines.push(`${indent}  </type>`);
  if (v.initialValue !== "") {
    lines.push(`${indent}  <initialValue>`);
    lines.push(`${indent}    <simpleValue value="${escapeXml(v.initialValue)}" />`);
    lines.push(`${indent}  </initialValue>`);
  }
  if (v.comment) {
    lines.push(`${indent}  <documentation>`);
    lines.push(`${indent}    <xhtml xmlns="${XHTML_NS}">${escapeXml(v.comment)}</xhtml>`);
    lines.push(`${indent}  </documentation>`);
  }
  lines.push(`${indent}</variable>`);
  return lines.join("\n");
}

function buildNestedPathXml(chainItems, indent = "          ") {
  // chainItems = [{ name, type, guid }, ...] where last item is leaf
  const openTags = chainItems
    .slice(0, -1)
    .map((it) => `<pathStructure name="${escapeXml(it.name)}" type="${escapeXml(it.type)}" objectGuid="${escapeXml(it.guid)}">`);
  const leaf = chainItems[chainItems.length - 1];
  const leafTag = `<pathStructure name="${escapeXml(leaf.name)}" type="${escapeXml(leaf.type)}" objectGuid="${escapeXml(leaf.guid)}" />`;
  const closeTags = openTags.map(() => `</pathStructure>`);
  const nested = [...openTags, leafTag, ...closeTags].join("\n" + indent + "    ");
  return `${indent}  <data name="http://www.inovance.com/plcopenxml/pathStructure" handleUnknown="discard">\n${indent}    ${nested}\n${indent}  </data>`;
}

function buildStandardProgChain({
  deviceName = "Device",
  deviceGuid = "",
  progGuid = "",
  folderPath = "",
  folderGuids = null, // optional map or array of real folder GUIDs
  parentPou = null, // { name, type, guid }
  leafName,
  leafType,
  leafGuid = "",
}) {
  const dGuid = deviceGuid || stableGuid(`dev:${deviceName}`);
  const pGuid = progGuid || stableGuid(`prog:${deviceName}:编程`);
  const chain = [
    { name: deviceName, type: "Logic_Device", guid: dGuid },
    { name: "编程", type: "Logic_ProgramManager", guid: pGuid },
  ];
  const folders = String(folderPath || "")
    .split(/[\\/]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  let acc = "";
  for (let i = 0; i < folders.length; i++) {
    const f = folders[i];
    acc = acc ? `${acc}/${f}` : f;
    let fGuid = "";
    if (Array.isArray(folderGuids) && folderGuids[i]) {
      fGuid = folderGuids[i];
    } else if (folderGuids && typeof folderGuids === "object" && folderGuids[acc]) {
      fGuid = folderGuids[acc];
    }
    chain.push({ name: f, type: "Logic_Folder", guid: fGuid || stableGuid(`folder:${deviceName}:${acc}`) });
  }
  if (parentPou && parentPou.name) {
    const pt = parentPou.type || "Logic_FB";
    const pg = parentPou.guid || stableGuid(`leaf:${deviceName}:${folderPath}::${pt}:${parentPou.name}`);
    chain.push({ name: parentPou.name, type: pt, guid: pg });
  }
  const lg = leafGuid || stableGuid(`leaf:${deviceName}:${folderPath}:${parentPou?.name || ""}:${leafType}:${leafName}`);
  chain.push({ name: leafName, type: leafType, guid: lg });
  return { chain, leafGuid: lg };
}

function buildInterfaceXml({ returnType = "", declaration = "", accessModifier = "", indent = "        " }) {
  const sections = parseStVarBlocks(declaration);
  const parts = [];
  if (returnType) {
    parts.push(`${indent}  <returnType>\n${stTypeToXml(returnType, indent + "    ")}\n${indent}  </returnType>`);
  }
  for (const sec of sections) {
    if (sec.variables.length === 0) continue;
    const tag = sec.xmlTag === "globalVars" ? "localVars" : sec.xmlTag;
    const attrs = [];
    if (sec.constant) attrs.push(`constant="true"`);
    if (sec.retain) attrs.push(`retain="true"`);
    if (sec.persistent) attrs.push(`persistent="true"`);
    const attrStr = attrs.length ? " " + attrs.join(" ") : "";
    const varsXml = sec.variables.map((v) => variableToXml(v, indent + "    ")).join("\n");
    parts.push(`${indent}  <${tag}${attrStr}>\n${varsXml}\n${indent}  </${tag}>`);
  }
  if (accessModifier) {
    const normMod =
      accessModifier.charAt(0).toUpperCase() + accessModifier.slice(1).toLowerCase();
    parts.push(
      `${indent}  <addData>\n${indent}    <data name="http://www.inovance.com/plcopenxml/accessModifiers" handleUnknown="implementation">\n${indent}      <accessModifiers ${normMod}="true" />\n${indent}    </data>\n${indent}  </addData>`
    );
  }
  return parts.length > 0 ? `${indent}<interface>\n${parts.join("\n")}\n${indent}</interface>` : `${indent}<interface />`;
}

function wrapProjectXml({ dataTypesXml = "", pousXml = "", addDataXml = "", productName = "iFA_MCP" }) {
  const now = new Date().toISOString().replace(/\.\d+Z$/, "");
  const dtBlock = dataTypesXml ? `    <dataTypes>\n${dataTypesXml}\n    </dataTypes>` : `    <dataTypes />`;
  const pouBlock = pousXml ? `    <pous>\n${pousXml}\n    </pous>` : `    <pous />`;
  const addBlock = addDataXml ? `\n  <addData>\n${addDataXml}\n  </addData>` : "";

  return `<?xml version="1.0" encoding="utf-8"?>
<project xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns="${PLCOPEN_NS}">
  <fileHeader companyName="汇川技术" companyURL="http://www.inovance.com" productName="${escapeXml(productName)}" productVersion="V1R5C3B5.R.2" creationDateTime="${now}" />
  <contentHeader name="${escapeXml(productName)}" author="iFA-MCP" language="ZH-CN">
    <coordinateInfo>
      <fbd><scaling x="1" y="1" /></fbd>
      <ld><scaling x="1" y="1" /></ld>
      <sfc><scaling x="1" y="1" /></sfc>
    </coordinateInfo>
  </contentHeader>
  <types>
${dtBlock}
${pouBlock}
  </types>
  <instances>
    <configurations />
  </instances>${addBlock}
</project>
`;
}

// --- Fragment builders (used both standalone AND in buildBundleXml) ---

export function buildPouFragment({
  name,
  pouType = "program",
  returnType = "",
  declaration = "",
  implementation = "",
  folderPath = "",
  documentation = "",
  deviceName = "Device",
  deviceGuid = "",
  progGuid = "",
  objectGuid = "",
}) {
  const normType =
    pouType === "FB" || pouType === "FunctionBlock" || pouType === "functionBlock"
      ? "functionBlock"
      : pouType === "FUN" || pouType === "Function" || pouType === "function"
      ? "function"
      : "program";
  const leafType = normType === "functionBlock" ? "Logic_FB" : normType === "function" ? "Logic_FUN" : "Logic_PRG";
  const itfXml = buildInterfaceXml({ returnType: normType === "function" ? returnType : "", declaration, indent: "        " });

  const { chain, leafGuid } = buildStandardProgChain({
    deviceName,
    deviceGuid,
    progGuid,
    folderPath,
    leafName: name,
    leafType,
    leafGuid: objectGuid,
  });

  const pathData = folderPath ? buildNestedPathXml(chain, "        ") + "\n" : "";
  const objIdData = `          <data name="http://www.inovance.com/plcopenxml/objectId" handleUnknown="discard">\n            <objectId>${leafGuid}</objectId>\n          </data>`;
  const docXml = documentation
    ? `\n        <documentation>\n          <xhtml xmlns="${XHTML_NS}">${escapeXml(documentation)}</xhtml>\n        </documentation>`
    : "";

  return `      <pou name="${escapeXml(name)}" pouType="${normType}">
${itfXml}
        <body>
          <ST>
            <xhtml xmlns="${XHTML_NS}">${escapeXml(implementation)}</xhtml>
          </ST>
        </body>
        <addData>
${pathData}${objIdData}
        </addData>${docXml}
      </pou>`;
}

export function buildGvlFragment({
  name,
  declaration = "",
  folderPath = "",
  documentation = "",
  deviceName = "Device",
  deviceGuid = "",
  progGuid = "",
  objectGuid = "",
}) {
  const hasHeader = /\bVAR_GLOBAL\b/i.test(declaration);
  const wrappedDecl = hasHeader ? declaration : `VAR_GLOBAL\n${declaration}\nEND_VAR`;
  const sections = parseStVarBlocks(wrappedDecl);
  const sec = sections[0] || { constant: false, retain: false, variables: [] };
  const extraSections = sections.slice(1).filter((s) => s.variables.length > 0);

  const attrs = [`name="${escapeXml(name)}"`];
  if (sec.constant) attrs.push(`constant="true"`);
  if (sec.retain) attrs.push(`retain="true"`);

  const varsXml = sec.variables.map((v) => variableToXml(v, "          ")).join("\n");
  const { chain, leafGuid } = buildStandardProgChain({
    deviceName,
    deviceGuid,
    progGuid,
    folderPath,
    leafName: name,
    leafType: "Logic_GV",
    leafGuid: objectGuid,
  });
  const pathData = folderPath ? buildNestedPathXml(chain, "        ") + "\n" : "";
  let mixedData = "";
  if (extraSections.length > 0) {
    const allNonEmpty = sections.filter((s) => s.variables.length > 0);
    const innerGvs = allNonEmpty
      .map((es) => {
        const ea = [];
        if (es.constant) ea.push(`constant="true"`);
        if (es.retain) ea.push(`retain="true"`);
        const eaStr = ea.length ? " " + ea.join(" ") : "";
        const evXml = es.variables.map((v) => variableToXml(v, "                ")).join("\n");
        return `              <globalVars${eaStr}>\n${evXml}\n              </globalVars>`;
      })
      .join("\n");
    mixedData = `          <data name="http://www.inovance.com/plcopenxml/mixedAttrsVarList" handleUnknown="implementation">\n            <mixedAttrsVarList>\n${innerGvs}\n            </mixedAttrsVarList>\n          </data>\n`;
  }
  const objIdData = `          <data name="http://www.inovance.com/plcopenxml/objectId" handleUnknown="discard">\n            <objectId>${leafGuid}</objectId>\n          </data>`;
  const docXml = documentation
    ? `\n        <documentation>\n          <xhtml xmlns="${XHTML_NS}">${escapeXml(documentation)}</xhtml>\n        </documentation>`
    : "";

  return `    <data name="http://www.inovance.com/plcopenxml/globalVars" handleUnknown="implementation">
      <globalVars ${attrs.join(" ")}>
${varsXml}
        <addData>
${pathData}${mixedData}${objIdData}
        </addData>${docXml}
      </globalVars>
    </data>`;
}

export function buildDutFragment({
  name,
  code = "",
  folderPath = "",
  documentation = "",
  deviceName = "Device",
  deviceGuid = "",
  progGuid = "",
  objectGuid = "",
}) {
  const src = String(code || "");
  const isStruct = /\bSTRUCT\b/i.test(src);

  let baseTypeXml = "";
  let leafType = "Logic_Struct";
  let extraDataXml = "";

  if (isStruct) {
    leafType = "Logic_Struct";
    const m = src.match(/\bSTRUCT\b([\s\S]*?)\bEND_STRUCT\b/i);
    const body = m ? m[1] : src;
    const fields = [];
    for (const line of body.split(/\r?\n/)) fields.push(...parseVarDeclLine(line));
    const fieldsXml = fields.map((f) => variableToXml(f, "            ")).join("\n");
    baseTypeXml = `        <baseType>\n          <struct>\n${fieldsXml}\n          </struct>\n        </baseType>`;
  } else {
    leafType = "Logic_Enum";
    const m = src.match(/\(([\s\S]*?)\)/);
    const body = m ? m[1] : src;
    const enumItems = [];
    for (const rawLine of body.split(/\r?\n/)) {
      const { code: c, comment } = splitCommentFromLine(rawLine);
      if (!c) continue;
      for (const part of c.split(",")) {
        const p = part.trim().replace(/;\s*$/, "");
        if (!p) continue;
        const em = p.match(/^([A-Za-z_]\w*)(?:\s*:=\s*(.+))?$/);
        if (em) enumItems.push({ name: em[1], value: em[2] ? em[2].trim() : "", comment });
      }
    }
    const valsXml = enumItems
      .map((ev) => `              <value name="${escapeXml(ev.name)}" value="${escapeXml(ev.value)}" />`)
      .join("\n");
    baseTypeXml = `        <baseType>\n          <enum>\n            <values>\n${valsXml}\n            </values>\n          </enum>\n        </baseType>`;

    const docEntries = enumItems.filter((ev) => ev.comment);
    if (docEntries.length > 0) {
      const evdXml = docEntries
        .map(
          (ev) =>
            `              <enumValue>\n                <name>${escapeXml(ev.name)}</name>\n                <documentation><xhtml xmlns="${XHTML_NS}">${escapeXml(ev.comment)}</xhtml></documentation>\n              </enumValue>`
        )
        .join("\n");
      extraDataXml = `          <data name="http://www.inovance.com/plcopenxml/enumValueDocumentation" handleUnknown="implementation">\n            <enumValueDocumentation>\n${evdXml}\n            </enumValueDocumentation>\n          </data>\n`;
    }
  }

  const { chain, leafGuid } = buildStandardProgChain({
    deviceName,
    deviceGuid,
    progGuid,
    folderPath,
    leafName: name,
    leafType,
    leafGuid: objectGuid,
  });
  const pathData = folderPath ? buildNestedPathXml(chain, "        ") + "\n" : "";
  const objIdData = `          <data name="http://www.inovance.com/plcopenxml/objectId" handleUnknown="discard">\n            <objectId>${leafGuid}</objectId>\n          </data>`;
  const docXml = documentation
    ? `\n        <documentation>\n          <xhtml xmlns="${XHTML_NS}">${escapeXml(documentation)}</xhtml>\n        </documentation>`
    : "";

  return `      <dataType name="${escapeXml(name)}">
${baseTypeXml}
        <addData>
${pathData}${extraDataXml}${objIdData}
        </addData>${docXml}
      </dataType>`;
}

export function buildActionFragment({
  parentPou,
  parentType = "Logic_FB",
  parentGuid = "",
  name,
  implementation = "",
  folderPath = "",
  folderGuids = null,
  deviceName = "Device",
  deviceGuid = "",
  progGuid = "",
  objectGuid = "",
}) {
  const { chain, leafGuid } = buildStandardProgChain({
    deviceName,
    deviceGuid,
    progGuid,
    folderPath,
    folderGuids,
    parentPou: { name: parentPou, type: parentType, guid: parentGuid },
    leafName: name,
    leafType: "Logic_POU_Action",
    leafGuid: objectGuid,
  });
  const pathData = buildNestedPathXml(chain, "        ");
  const objIdData = `          <data name="http://www.inovance.com/plcopenxml/objectId" handleUnknown="discard">\n            <objectId>${leafGuid}</objectId>\n          </data>`;

  return `    <data name="http://www.inovance.com/plcopenxml/action" handleUnknown="implementation">
      <action name="${escapeXml(name)}">
        <body>
          <ST>
            <xhtml xmlns="${XHTML_NS}">${escapeXml(implementation)}</xhtml>
          </ST>
        </body>
        <addData>
${pathData}
${objIdData}
        </addData>
      </action>
    </data>`;
}

export function buildMethodFragment({
  parentPou,
  parentType = "Logic_FB",
  parentGuid = "",
  name,
  accessModifier = "Public",
  returnType = "",
  declaration = "",
  implementation = "",
  folderPath = "",
  folderGuids = null,
  deviceName = "Device",
  deviceGuid = "",
  progGuid = "",
  objectGuid = "",
}) {
  const { chain, leafGuid } = buildStandardProgChain({
    deviceName,
    deviceGuid,
    progGuid,
    folderPath,
    folderGuids,
    parentPou: { name: parentPou, type: parentType, guid: parentGuid },
    leafName: name,
    leafType: "Logic_POU_Method",
    leafGuid: objectGuid,
  });
  const itfXml = buildInterfaceXml({ returnType, declaration, accessModifier, indent: "        " });
  const pathData = buildNestedPathXml(chain, "        ");

  return `    <data name="http://www.inovance.com/plcopenxml/pouMethod" handleUnknown="implementation">
      <method name="${escapeXml(name)}" objectId="${leafGuid}">
${itfXml}
        <body>
          <ST>
            <xhtml xmlns="${XHTML_NS}">${escapeXml(implementation)}</xhtml>
          </ST>
        </body>
        <addData>
${pathData}
        </addData>
      </method>
    </data>`;
}

export function buildPropertyFragment({
  parentPou,
  parentType = "Logic_FB",
  parentGuid = "",
  name,
  returnType = "BOOL",
  accessModifier = "Public",
  getCode = "",
  setCode = "",
  hasGet = true,
  hasSet = true,
  folderPath = "",
  folderGuids = null,
  deviceName = "Device",
  deviceGuid = "",
  progGuid = "",
  objectGuid = "",
}) {
  const { chain, leafGuid } = buildStandardProgChain({
    deviceName,
    deviceGuid,
    progGuid,
    folderPath,
    folderGuids,
    parentPou: { name: parentPou, type: parentType, guid: parentGuid },
    leafName: name,
    leafType: "Logic_POU_Property",
    leafGuid: objectGuid,
  });
  const itfXml = buildInterfaceXml({ returnType, accessModifier, indent: "        " });
  const accItf = buildInterfaceXml({ accessModifier, indent: "          " });
  const pathData = buildNestedPathXml(chain, "        ");

  const getXml = hasGet
    ? `        <getAccessor>\n${accItf}\n          <body>\n            <ST>\n              <xhtml xmlns="${XHTML_NS}">${escapeXml(getCode)}</xhtml>\n            </ST>\n          </body>\n        </getAccessor>`
    : "";
  const setXml = hasSet
    ? `        <setAccessor>\n${accItf}\n          <body>\n            <ST>\n              <xhtml xmlns="${XHTML_NS}">${escapeXml(setCode)}</xhtml>\n            </ST>\n          </body>\n        </setAccessor>`
    : "";

  return `    <data name="http://www.inovance.com/plcopenxml/pouProperty" handleUnknown="implementation">
      <property name="${escapeXml(name)}" objectId="${leafGuid}">
${itfXml}
${[getXml, setXml].filter(Boolean).join("\n")}
        <addData>
${pathData}
        </addData>
      </property>
    </data>`;
}

export function buildTaskFragment({
  name = "MainTask",
  priority = 2,
  kindOfTask = "Cyclic",
  interval = 4,
  intervalUnit = "ms",
  watchdogEnabled = false,
  watchdogTime = 0,
  pouInstances = [],
  deviceName = "Device",
  deviceGuid = "",
  taskMgrGuid = "",
  objectGuid = "",
}) {
  const dGuid = deviceGuid || stableGuid(`dev:${deviceName}`);
  const tmGuid = taskMgrGuid || stableGuid(`taskmgr:${deviceName}:任务配置`);
  const tGuid = objectGuid || stableGuid(`task:${deviceName}:${name}`);

  const chain = [
    { name: deviceName, type: "Logic_Device", guid: dGuid },
    { name: "任务配置", type: "Logic_TaskManager", guid: tmGuid },
    { name, type: "Logic_Task", guid: tGuid },
  ];
  const pathData = buildNestedPathXml(chain, "        ");
  const pouLines = (pouInstances || [])
    .map((p) => {
      const pName = typeof p === "string" ? p : p.name;
      const pType = typeof p === "string" ? "Program" : p.typeName || "Program";
      return `        <pouInstance name="${escapeXml(pName)}" typeName="${escapeXml(pType)}" />`;
    })
    .join("\n");

  const wdStr = watchdogEnabled ? "True" : "False";
  return `    <data name="http://www.inovance.com/plcopenxml/task" handleUnknown="implementation">
      <task name="${escapeXml(name)}" priority="${priority}" isSystem="False" multiType="Default" masterTaskType="Default">
${pouLines}
        <addData>
${pathData}
          <data name="http://www.inovance.com/plcopenxml/taskSettings" handleUnknown="implementation">
            <taskSettings kindOfTask="${escapeXml(kindOfTask)}" interval="${interval}" intervalUnit="${escapeXml(intervalUnit)}">
              <watchdog enabled="${wdStr}" timeUnit="ms" time="${watchdogTime}" sensitivity="1" />
            </taskSettings>
          </data>
          <data name="http://www.inovance.com/plcopenxml/objectId" handleUnknown="discard">
            <objectId>${tGuid}</objectId>
          </data>
        </addData>
      </task>
    </data>`;
}

// --- Standalone full-document wrappers ---

export function buildPouXml(opts) {
  return wrapProjectXml({ pousXml: buildPouFragment(opts), productName: `iFA_MCP_${opts.name}` });
}

export function buildGvlXml(opts) {
  return wrapProjectXml({ addDataXml: buildGvlFragment(opts), productName: `iFA_MCP_${opts.name}` });
}

export function buildDutXml(opts) {
  return wrapProjectXml({ dataTypesXml: buildDutFragment(opts), productName: `iFA_MCP_${opts.name}` });
}

export function buildActionXml(opts) {
  return wrapProjectXml({ addDataXml: buildActionFragment(opts), productName: `iFA_MCP_${opts.parentPou}_${opts.name}` });
}

export function buildMethodXml(opts) {
  return wrapProjectXml({ addDataXml: buildMethodFragment(opts), productName: `iFA_MCP_${opts.parentPou}_${opts.name}` });
}

export function buildPropertyXml(opts) {
  return wrapProjectXml({ addDataXml: buildPropertyFragment(opts), productName: `iFA_MCP_${opts.parentPou}_${opts.name}` });
}

export function buildTaskXml(opts) {
  return wrapProjectXml({ addDataXml: buildTaskFragment(opts), productName: `iFA_MCP_Task_${opts.name}` });
}

/**
 * Build an atomic multi-object PLCopenXML v2.01 bundle containing any mix of:
 * duts, gvls, pous, actions, methods, properties, tasks.
 */
export function buildBundleXml({
  duts = [],
  gvls = [],
  pous = [],
  actions = [],
  methods = [],
  properties = [],
  tasks = [],
  deviceName = "Device",
  deviceGuid = "",
  progGuid = "",
  taskMgrGuid = "",
}) {
  const ctx = { deviceName, deviceGuid, progGuid };
  const pouMeta = new Map();
  for (const p of pous) {
    const normType =
      p.pouType === "FB" || p.pouType === "FunctionBlock" || p.pouType === "functionBlock"
        ? "Logic_FB"
        : p.pouType === "FUN" || p.pouType === "Function" || p.pouType === "function"
        ? "Logic_FUN"
        : "Logic_PRG";
    const fp = p.folderPath || "";
    const pGuid = p.objectGuid || stableGuid(`leaf:${deviceName}:${fp}::${normType}:${p.name}`);
    pouMeta.set(String(p.name || "").toLowerCase(), { parentType: normType, folderPath: fp, parentGuid: pGuid });
  }
  const enrichChild = (item) => {
    const pm = pouMeta.get(String(item.parentPou || "").toLowerCase());
    if (!pm) return { ...ctx, ...item };
    return {
      ...ctx,
      ...item,
      parentType: item.parentType || pm.parentType,
      folderPath: item.folderPath !== undefined && item.folderPath !== "" ? item.folderPath : pm.folderPath,
      parentGuid: item.parentGuid || pm.parentGuid,
    };
  };
  const dataTypesXml = duts.map((d) => buildDutFragment({ ...ctx, ...d })).join("\n");
  const pousXml = pous.map((p) => buildPouFragment({ ...ctx, ...p })).join("\n");
  const addParts = [
    ...gvls.map((g) => buildGvlFragment({ ...ctx, ...g })),
    ...actions.map((a) => buildActionFragment(enrichChild(a))),
    ...methods.map((m) => buildMethodFragment(enrichChild(m))),
    ...properties.map((p) => buildPropertyFragment(enrichChild(p))),
    ...tasks.map((t) => buildTaskFragment({ deviceName, deviceGuid, taskMgrGuid, ...t })),
  ];
  return wrapProjectXml({
    dataTypesXml,
    pousXml,
    addDataXml: addParts.join("\n"),
    productName: "iFA_MCP_Bundle",
  });
}

/**
 * Losslessly extract a raw `<pou name="...">...</pou>` element, its real pathStructure metadata
 * (device/prog/folder/parent GUIDs), and all of its existing `<action>` / `<method>` / `<property>`
 * `<data ...>` blocks from an exported iFA PLCopenXML string.
 *
 * Why needed: iFA Evolution's PLCopenXML importer silently ignores orphan `<action>` / `<method>` /
 * `<property>` XML files unless their parent `<pou>` is also included in `<types><pous>`.
 * Re-including the raw exported `<pou>` and existing sibling members guarantees lossless preservation
 * (including graphical LD/FBD bodies and sibling actions) when adding/updating a single OO member.
 */
export function extractRawPouContextFromXml(xmlText, parentPouName) {
  const targetLower = String(parentPouName || "").toLowerCase();
  if (!xmlText || !targetLower) return null;

  // 1. Find raw <pou ...>...</pou> block
  let rawPouXml = "";
  const pouRe = /<pou\b([^>]*)>[\s\S]*?<\/pou>/g;
  let m;
  while ((m = pouRe.exec(xmlText)) !== null) {
    const attrs = parseAttrs(m[1]);
    if ((attrs.name || "").toLowerCase() === targetLower) {
      rawPouXml = m[0];
      break;
    }
  }
  if (!rawPouXml) return null;

  // Parse pathStructure of the raw <pou> to extract exact real GUIDs
  const pouDom = parseXml(rawPouXml);
  const chain = extractPathChain(pouDom);
  const devNode = chain.find((s) => s.type === "Logic_Device");
  const progNode = chain.find((s) => s.type === "Logic_ProgramManager");
  const folderNodes = chain.filter((s) => s.type === "Logic_Folder");
  const parentNode = chain.find((s) => s.type === "Logic_FB" || s.type === "Logic_PRG" || s.type === "Logic_FUN");

  // 2. Find all top-level <data name=".../action|pouMethod|pouProperty">...</data> blocks belonging to this parentPou
  const siblingMembers = [];
  const dataOpenRe = /<data\b([^>]*name="http:\/\/www\.inovance\.com\/plcopenxml\/(action|pouMethod|pouProperty)"[^>]*)>/g;
  let dm;
  while ((dm = dataOpenRe.exec(xmlText)) !== null) {
    const startIdx = dm.index;
    const tagKind = dm[2] === "action" ? "action" : dm[2] === "pouMethod" ? "method" : "property";
    // Find matching </data> accounting for nested <data> inside <addData>
    let depth = 1;
    let scanIdx = startIdx + dm[0].length;
    const nextTagRe = /<(\/?)data\b[^>]*(\/?)>/g;
    nextTagRe.lastIndex = scanIdx;
    let endIdx = -1;
    let tm;
    while ((tm = nextTagRe.exec(xmlText)) !== null) {
      if (tm[1] === "/") {
        depth--;
        if (depth === 0) {
          endIdx = tm.index + tm[0].length;
          break;
        }
      } else if (tm[2] !== "/") {
        depth++;
      }
    }
    if (endIdx < 0) continue;
    const blockXml = xmlText.slice(startIdx, endIdx);
    const blockDom = parseXml(blockXml);
    const inner = blockDom.children?.[0];
    if (!inner) continue;
    const mChain = extractPathChain(inner);
    const owner = extractParentPouFromChain(mChain);
    if (owner.name.toLowerCase() === targetLower) {
      siblingMembers.push({
        kind: tagKind,
        name: inner.attrs?.name || "",
        xml: blockXml,
      });
    }
  }

  return {
    rawPouXml,
    deviceName: devNode?.name || "Device",
    deviceGuid: devNode?.guid || "",
    progGuid: progNode?.guid || "",
    folderPath: folderNodes.map((f) => f.name).join("/"),
    folderGuids: folderNodes.map((f) => f.guid),
    parentType: parentNode?.type || (pouDom.attrs?.pouType === "program" ? "Logic_PRG" : "Logic_FB"),
    parentGuid: parentNode?.guid || extractObjectId(pouDom, chain),
    siblingMembers,
  };
}

/**
 * Wrap a parent POU (extracted losslessly from exported XML) together with all preserved sibling
 * actions/methods/properties plus one or more new/updated member fragments.
 */
export function buildPouMemberUpsertXml({
  rawPouContext,
  upserts = [], // [{ kind: 'action'|'method'|'property', name: string, xml: string }]
  productName = "iFA_MCP_MemberUpsert",
}) {
  const replaceKeys = new Set(upserts.map((u) => `${u.kind}:${String(u.name || "").toLowerCase()}`));
  const keptSiblings = (rawPouContext.siblingMembers || [])
    .filter((s) => !replaceKeys.has(`${s.kind}:${String(s.name || "").toLowerCase()}`))
    .map((s) => s.xml);

  const addParts = [...keptSiblings, ...upserts.map((u) => u.xml)];
  return wrapProjectXml({
    pousXml: rawPouContext.rawPouXml,
    addDataXml: addParts.join("\n"),
    productName,
  });
}
