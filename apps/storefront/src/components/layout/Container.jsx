/** Constrains content to the shared responsive width using any requested element. */
export function Container({ as: Component = "div", className = "", children, ...props }) {
  return (
    <Component className={`mx-auto w-full max-w-site px-gutter ${className}`} {...props}>
      {children}
    </Component>
  );
}
