/**
 * openfatture/no-literal-ui-text: user-visible text comes from the message catalogues (plan §8.2 PR-16).
 *
 * Reports a string that contains a letter and would reach the user without going through `t()`:
 * - JSX text (`<p>Testo</p>`) and string expressions in JSX children (`{'Testo'}`, `{ok ? 'Sì' : 'No'}`);
 * - the value of a user-visible attribute or prop (`aria-label`, `placeholder`, `title`, `label`, …);
 * - the first argument of a notification call (`notify('…')`, `toast.error('…')`);
 * - a sentence passed to an error constructor shown to users (`new Error('Qualcosa è andato storto')`).
 *
 * Strings without letters (`·`, `—`, `%`, `+ `) and the `allow` list (brand and protocol names that are the same in
 * every language) pass. Attribute values such as `className`, `href` or `type` are not checked.
 */
const LETTER = /\p{L}/u;

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: { description: 'User-visible text must come from the i18n catalogues (apps/web/src/i18n).' },
    schema: [{
      type: 'object',
      properties: {
        attributes: { type: 'array', items: { type: 'string' } },
        callees: { type: 'array', items: { type: 'string' } },
        errorConstructors: { type: 'array', items: { type: 'string' } },
        allow: { type: 'array', items: { type: 'string' } },
      },
      additionalProperties: false,
    }],
    messages: {
      literal: 'User-visible text "{{text}}" is hard-coded: add it to src/i18n/it.json and en.json and use t().',
    },
  },
  create(context) {
    const options = context.options[0] ?? {};
    const attributes = new Set(options.attributes ?? []);
    const callees = new Set(options.callees ?? []);
    const errorConstructors = new Set(options.errorConstructors ?? []);
    const allow = new Set(options.allow ?? []);
    const visible = text => { const trimmed = text.trim(); return LETTER.test(trimmed) && !allow.has(trimmed); };
    const report = (node, text) => context.report({ node, messageId: 'literal', data: { text: text.trim().slice(0, 40) } });

    /** Reports the string parts of an expression that would be rendered as they are. */
    function inspect(node, sentencesOnly = false) {
      if (!node) return;
      const check = text => visible(text) && (!sentencesOnly || /\s/.test(text.trim()));
      switch (node.type) {
        case 'Literal': if (typeof node.value === 'string' && check(node.value)) report(node, node.value); break;
        case 'TemplateLiteral': for (const quasi of node.quasis) if (check(quasi.value.cooked ?? '')) report(quasi, quasi.value.cooked ?? ''); break;
        case 'ConditionalExpression': inspect(node.consequent, sentencesOnly); inspect(node.alternate, sentencesOnly); break;
        case 'LogicalExpression': inspect(node.right, sentencesOnly); break;
        case 'JSXExpressionContainer': inspect(node.expression, sentencesOnly); break;
        default: break;
      }
    }
    const calleeName = callee => callee.type === 'Identifier' ? callee.name
      : callee.type === 'MemberExpression' && !callee.computed && callee.object.type === 'Identifier' && callee.property.type === 'Identifier' ? `${callee.object.name}.${callee.property.name}` : undefined;

    return {
      JSXText(node) { if (visible(node.value)) report(node, node.value); },
      JSXExpressionContainer(node) {
        if (node.parent.type === 'JSXElement' || node.parent.type === 'JSXFragment') inspect(node.expression);
      },
      JSXAttribute(node) {
        const name = node.name.type === 'JSXNamespacedName' ? `${node.name.namespace.name}:${node.name.name.name}` : node.name.name;
        if (attributes.has(name)) inspect(node.value);
      },
      CallExpression(node) {
        const name = calleeName(node.callee);
        if (name && callees.has(name)) inspect(node.arguments[0]);
      },
      NewExpression(node) {
        if (node.callee.type === 'Identifier' && errorConstructors.has(node.callee.name)) for (const argument of node.arguments) inspect(argument, true);
      },
    };
  },
};
