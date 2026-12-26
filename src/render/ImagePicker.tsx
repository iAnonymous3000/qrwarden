import type { RefObject } from "preact";
import { COPY } from "../copy";
import { IMAGE_TYPES } from "../image/policy";

export interface PickerHandlers {
  readonly begin: (input: HTMLInputElement) => boolean;
  readonly finish: (input: HTMLInputElement, files: readonly File[]) => void;
}

/** Both the visible label at home and the recovery button open the same
 * kind of native chooser. Leave it mounted through foreground checks. */
export function ImagePicker({ disabled, handlers, trigger }: {
  disabled: boolean;
  handlers: PickerHandlers;
  /** A separate accessible button operates the input on recovery screens. */
  trigger?: RefObject<HTMLInputElement>;
}) {
  return (
    <input
      {...(trigger
        ? { ref: trigger, tabIndex: -1, "aria-hidden": true }
        : {
          "aria-label": COPY.sourceImageTitle,
          "aria-describedby": "image-source-hint image-types",
        })}
      class="visually-hidden"
      type="file"
      accept={IMAGE_TYPES.join(",")}
      disabled={disabled}
      onClick={(event) => {
        if (!handlers.begin(event.currentTarget)) event.preventDefault();
      }}
      onCancel={(event) => handlers.finish(event.currentTarget, [])}
      onChange={(event) => {
        const input = event.currentTarget;
        const files = Array.from(input.files ?? []);
        // The next choice of the same photo must also deliver a change.
        input.value = "";
        handlers.finish(input, files);
      }}
    />
  );
}
