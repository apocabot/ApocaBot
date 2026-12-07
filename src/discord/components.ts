/**
 * Buttons and modals. A component's custom_id is "<command>:<action>:<payload>", so the router
 * can hand clicks and form submissions back to the command that created them.
 */
import {
  ButtonStyle,
  ComponentType,
  InteractionResponseType,
  TextInputStyle,
  type APIActionRowComponent,
  type APIButtonComponent,
  type APIModalInteractionResponse,
  type APIModalSubmission,
} from 'discord-api-types/v10';

export const CUSTOM_ID_MAX = 100;

export function customId(command: string, action: string, payload = ''): string {
  return `${command}:${action}:${payload}`;
}

export function parseCustomId(id: string): { command: string; action: string; payload: string } {
  const [command = '', action = '', ...rest] = id.split(':');
  return { command, action, payload: rest.join(':') };
}

/** A row with one secondary button, or undefined if the custom_id would be too long. */
export function buttonRow(label: string, id: string): APIActionRowComponent<APIButtonComponent> | undefined {
  if (id.length > CUSTOM_ID_MAX) return undefined;
  return {
    type: ComponentType.ActionRow,
    components: [{ type: ComponentType.Button, style: ButtonStyle.Secondary, label, custom_id: id }],
  };
}

export interface ModalField {
  id: string;
  label: string;
  description?: string;
  paragraph?: boolean;
  value?: string;
  placeholder?: string;
  required?: boolean;
  maxLength?: number;
  /** Makes the field a menu of these choices instead of a text input (`value` picks the default). */
  options?: { label: string; value: string; description?: string }[];
  /** A menu where any number can be chosen (none included); `values` are chosen to begin with. */
  multiple?: boolean;
  values?: string[];
}

/** A modal of up to 5 labelled text inputs or menus. */
export function modal(id: string, title: string, fields: ModalField[]): APIModalInteractionResponse {
  return {
    type: InteractionResponseType.Modal,
    data: {
      custom_id: id,
      title: title.slice(0, 45),
      components: fields.slice(0, 5).map((f) => ({
        type: ComponentType.Label,
        label: f.label.slice(0, 45),
        ...(f.description ? { description: f.description.slice(0, 100) } : {}),
        component: f.options
          ? {
              type: ComponentType.StringSelect,
              custom_id: f.id,
              required: f.required ?? false,
              options: f.options.slice(0, 25).map((o) => ({
                label: o.label.slice(0, 100),
                value: o.value,
                ...(o.description ? { description: o.description.slice(0, 100) } : {}),
                ...(o.value === f.value || f.values?.includes(o.value) ? { default: true } : {}),
              })),
              ...(f.multiple ? { min_values: 0, max_values: Math.min(25, f.options.length) } : {}),
            }
          : {
              type: ComponentType.TextInput,
              custom_id: f.id,
              style: f.paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short,
              required: f.required ?? false,
              ...(f.value ? { value: f.value.slice(0, f.maxLength ?? 4000) } : {}),
              ...(f.placeholder ? { placeholder: f.placeholder.slice(0, 100) } : {}),
              ...(f.maxLength ? { max_length: f.maxLength } : {}),
            },
      })),
    },
  };
}

/** Every value chosen in each menu of a submitted modal, keyed by custom_id (a menu with none chosen maps to []). */
export function modalChoices(data: APIModalSubmission): Map<string, string[]> {
  const chosen = new Map<string, string[]>();
  const visit = (c: unknown) => {
    if (!c || typeof c !== 'object') return;
    const o = c as { type?: number; custom_id?: string; values?: unknown; component?: unknown; components?: unknown[] };
    if (o.type === ComponentType.StringSelect && o.custom_id && Array.isArray(o.values))
      chosen.set(o.custom_id, o.values.map(String));
    if (o.component) visit(o.component);
    o.components?.forEach(visit);
  };
  data.components.forEach(visit);
  return chosen;
}

/**
 * Values from a submitted modal, keyed by component custom_id (labels or legacy rows). A menu gives
 * its first chosen value ('' if none).
 */
export function modalValues(data: APIModalSubmission): Map<string, string> {
  const values = new Map<string, string>();
  const visit = (c: unknown) => {
    if (!c || typeof c !== 'object') return;
    const o = c as {
      type?: number;
      custom_id?: string;
      value?: unknown;
      values?: unknown;
      component?: unknown;
      components?: unknown[];
    };
    if (o.type === ComponentType.TextInput && o.custom_id && typeof o.value === 'string')
      values.set(o.custom_id, o.value);
    if (o.type === ComponentType.StringSelect && o.custom_id && Array.isArray(o.values))
      values.set(o.custom_id, String(o.values[0] ?? ''));
    if (o.component) visit(o.component);
    o.components?.forEach(visit);
  };
  data.components.forEach(visit);
  return values;
}
