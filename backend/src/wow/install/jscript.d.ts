/** A Windows Script Host script the engine ships as data (`import … with { type: "text" }`). */
declare module "*.jscript" {
  const source: string;
  export default source;
}
