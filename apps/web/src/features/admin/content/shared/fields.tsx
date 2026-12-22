import type {
  InputHTMLAttributes,
  ReactNode,
  Ref,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";

import { Field, Input, Select, Textarea, fieldDescribedBy } from "@/components/ui/field";

interface Common {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  optional?: boolean;
  fieldClassName?: string;
}

const describe = ({ id, hint, error }: Common) => ({
  id,
  "aria-invalid": error ? true : undefined,
  "aria-describedby": fieldDescribedBy(id, hint, error),
});

function split<T extends Common>(props: T) {
  const { label, hint, error, optional, fieldClassName, ...control } = props;
  return {
    field: { id: props.id, label, hint, error, optional, className: fieldClassName },
    control,
  };
}

/** A labelled text input with its hint and error wired up. Spread `register(...)` onto it. */
export function TextField(
  props: Common & InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> },
) {
  const { field, control } = split(props);
  return (
    <Field {...field}>
      <Input {...control} {...describe(props)} />
    </Field>
  );
}

export function TextareaField(
  props: Common & TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> },
) {
  const { field, control } = split(props);
  return (
    <Field {...field}>
      <Textarea {...control} {...describe(props)} />
    </Field>
  );
}

export function SelectField(
  props: Common &
    SelectHTMLAttributes<HTMLSelectElement> & { ref?: Ref<HTMLSelectElement>; children: ReactNode },
) {
  const { field, control } = split(props);
  return (
    <Field {...field}>
      <Select {...control} {...describe(props)} />
    </Field>
  );
}
