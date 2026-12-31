// Text with live values in it, for text and button components: '{time}',
// '{note}', '{tasks}'… An unknown name stays as it's written. Pure.

export const TEMPLATE_VALUES = [
  { id: 'time', label: 'Time' },
  { id: 'date', label: 'Date' },
  { id: 'weekday', label: 'Day of the week' },
  { id: 'greeting', label: 'Greeting' },
  { id: 'note', label: 'Open note' },
  { id: 'folder', label: 'Its folder' },
  { id: 'words', label: 'Its words' },
  { id: 'vault', label: 'Vault' },
  { id: 'notes', label: 'Number of notes' },
  { id: 'tasks', label: 'Open tasks' }
];

const TOKEN = /\{(\w+)\}/g;

// `values`: { [name]: string | () => string } (a function runs only when the
// text uses it).
export function fillTemplate(text, values) {
  return String(text ?? '').replace(TOKEN, (token, name) => {
    if (!Object.hasOwn(values, name)) return token;
    const value = values[name];
    return String((typeof value === 'function' ? value() : value) ?? '');
  });
}

export const usesTime = (text) => /\{(time|date|weekday|greeting)\}/.test(String(text ?? ''));
