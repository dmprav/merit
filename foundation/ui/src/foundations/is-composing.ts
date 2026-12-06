// Safari ends composition before the Enter that confirms it and reports keyCode 229.
export const isComposing = ({ isComposing, keyCode }: KeyboardEvent) =>
  isComposing || keyCode === 229;
