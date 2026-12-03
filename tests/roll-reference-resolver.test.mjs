import test from "node:test";
import assert from "node:assert/strict";
import { resolveRollReference, appendRollReference } from "../module/utils/roll-reference-resolver.mjs";

const attributes = { dx: { final: 14 }, iq: { final: 12 }, vont: { final: 11 } };
const skill = (name, nh, specialization = "") => ({ id: `${name}-${specialization}`, type: "skill", name, system: { final_nh: nh, specialization } });

test("picker additions retain alternatives and modifiers and leave repeated skills intact", () => {
  assert.equal(appendRollReference("", "Arco"), "Arco");
  assert.equal(appendRollReference("DX-5, Espada-2", "Arco"), "DX-5, Espada-2, Arco");
  assert.equal(appendRollReference(" DX-5, Éspada-2 ", "espada"), " DX-5, Éspada-2 ");
  assert.equal(appendRollReference("Armas(RIFLE)-2", "Armas (Rifle)"), "Armas(RIFLE)-2");
  assert.equal(appendRollReference("Armas (Rifle)", "Armas (Pistola)"), "Armas (Rifle), Armas (Pistola)");
  assert.equal(appendRollReference("DX-5", ""), "DX-5");
});

test("picker additions stay inside min/max expressions and resolve with the same selection rule", () => {
  for (const mode of ["maior", "menor", "max", "min"]) {
    const result = appendRollReference(`${mode}(DX-5, IQ-1)`, "Arco");
    assert.equal(result, `${mode}(DX-5, IQ-1, Arco)`);
    assert.equal(resolveRollReference(result, attributes, [skill("Arco", 15)]).value, ["min", "menor"].includes(mode) ? 9 : 15);
  }
  assert.equal(appendRollReference(" MAX (DX-5, Armas (Rifle, Pesado)-2) ", "Arco"), " MAX (DX-5, Armas (Rifle, Pesado)-2, Arco) ");
  assert.equal(appendRollReference("menor()", "Arco"), "menor(Arco)");
});

test("ignora perícia não possuída ao escolher o melhor valor", () => {
  assert.deepEqual(resolveRollReference("DX-5, Arco", attributes, []), { available: true, value: 9, label: "DX-5", sourceType: "attribute" });
});

test("usa perícia possuída quando ela é a melhor alternativa", () => {
  assert.equal(resolveRollReference("DX-5, Arco", attributes, [skill("Arco", 12)]).value, 12);
});

test("encontra nome e especialização nos campos separados da perícia", () => {
  const skills = [skill("Armas", 13, "Rifle"), skill("Armas", 15, "Pistola")];
  const result = resolveRollReference("armas ( pÍstola )", attributes, skills);
  assert.equal(result.value, 15);
  assert.equal(result.label, "Armas (Pistola)");
});

test("não aceita outra especialização e não inventa NH 10", () => {
  const result = resolveRollReference("Armas (Arco)", attributes, [skill("Armas", 15, "Pistola")]);
  assert.deepEqual(result, { available: false, value: null, label: "N/A", sourceType: "unavailable" });
});

test("preserva maior, menor, números fixos e modificadores", () => {
  assert.equal(resolveRollReference("maior(DX-5, IQ-1)", attributes).value, 11);
  assert.equal(resolveRollReference("menor(DX-5, IQ-1)", attributes).value, 9);
  assert.equal(resolveRollReference("12+2", attributes).value, 14);
});test("aceita aliases ingleses nas referências de rolagem", () => {
  assert.equal(resolveRollReference("Will-2", attributes).value, 9);
  assert.equal(resolveRollReference("Dexterity", attributes).value, 14);
});