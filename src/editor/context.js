// What the editor's extensions need from the app (the vault, navigation,
// opening links and files), handed in once through a facet. The object is
// stable for the editor's life; its methods read the current app state.
import { Facet } from '@codemirror/state';

export const editorContext = Facet.define({
  combine: (values) => values[0] || {}
});

// The id of the note a state is.
export const noteOf = Facet.define({ combine: (values) => values[0] ?? null });

export function contextOf(view) {
  return view.state.facet(editorContext);
}
