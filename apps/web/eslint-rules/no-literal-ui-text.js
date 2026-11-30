/**
 * openfatture/no-literal-ui-text: user-visible text comes from the message catalogues (plan §8.2 PR-16).
 *
 * Reports a string that contains a letter and would reach the user without going through `t()`:
 * - JSX text (`<p>Testo</p>`) and string expressions in JSX children (`{'Testo'}`, `{ok ? 'Sì' : 'No'}`,
 *   `{'Totale: ' + n}`);
 * - the value of a user-visible attribute or prop (`aria-label`, `placeholder`, `title`, `label`, `text`, …);
 * - `value` and `defaultValue`, which an input shows (`<Input value="Italia" />`), except on elements whose value is
 *   a code the user never reads (`valueExempt`: options, toggles, buttons) and on hidden, checkbox and radio inputs;
 * - the first argument of a notification call (`notify('…')`, `toast.info('…')`), and the messages of `toast.promise`;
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
        valueAttributes: { type: 'array', items: { type: 'string' } },
        valueExempt: { type: 'array', items: { type: 'string' } },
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
    const valueAttributes = new Set(options.valueAttributes ?? []);
    const valueExempt = new Set(options.valueExempt ?? []);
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
        case 'BinaryExpression': if (node.operator === '+') { inspect(node.left, sentencesOnly); inspect(node.right, sentencesOnly); } break;
        case 'JSXExpressionContainer': inspect(node.expression, sentencesOnly); break;
        default: break;
      }
    }
    const elementName = name => name.type === 'JSXIdentifier' ? name.name
      : name.type === 'JSXMemberExpression' ? `${elementName(name.object)}.${name.property.name}` : undefined;
    /** The literal `type` of an element (`<input type="hidden">`), if it has one. */
    const literalType = element => {
      const type = element.attributes.find(attribute => attribute.type === 'JSXAttribute' && attribute.name.name === 'type');
      return type?.value?.type === 'Literal' ? type.value.value : undefined;
    };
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
        else if (valueAttributes.has(name)) {
          const element = node.parent;
          if (!valueExempt.has(elementName(element.name)) && !['hidden', 'checkbox', 'radio'].includes(literalType(element))) inspect(node.value);
        }
      },
      CallExpression(node) {
        const name = calleeName(node.callee);
        if (!name || !callees.has(name)) return;
        // toast.promise(promise, { loading, success, error }): the messages are the second argument's properties.
        if (name.endsWith('.promise')) {
          const messages = node.arguments[1];
          if (messages?.type === 'ObjectExpression') for (const property of messages.properties) if (property.type === 'Property') inspect(property.value);
        } else inspect(node.arguments[0]);
      },
      NewExpression(node) {
        if (node.callee.type === 'Identifier' && errorConstructors.has(node.callee.name)) for (const argument of node.arguments) inspect(argument, true);
      },
    };
  },
};
