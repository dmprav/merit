// Vite emits the TanStack server entry during the image build.
declare module "*/dist/server/server.js" {
  const server: {
    fetch(request: Request): Promise<Response>;
    verifyDatabase(): Promise<void>;
    close(): Promise<void>;
  };

  export default server;
}
