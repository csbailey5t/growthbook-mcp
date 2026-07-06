import { describe, expect, it } from "vitest";
import { resolveHttpConfig } from "../src/http-server.js";

describe("resolveHttpConfig", () => {
  it("applies defaults with a token set", () => {
    const config = resolveHttpConfig({ MCP_SERVER_TOKEN: "secret" });
    expect(config).toEqual({
      host: "127.0.0.1",
      port: 3000,
      path: "/mcp",
      token: "secret",
      allowedHosts: undefined,
    });
  });

  it("resolves a custom port and path", () => {
    const config = resolveHttpConfig({
      MCP_SERVER_TOKEN: "secret",
      MCP_HTTP_PORT: "8080",
      MCP_HTTP_PATH: "/growthbook/mcp",
    });
    expect(config.port).toBe(8080);
    expect(config.path).toBe("/growthbook/mcp");
  });

  it.each(["mcp", "/mcp?v2", "/mcp+beta", "/mcp(1)", "/health"])(
    "rejects unsafe or reserved path %s",
    (path) => {
      expect(() =>
        resolveHttpConfig({ MCP_SERVER_TOKEN: "secret", MCP_HTTP_PATH: path })
      ).toThrow(/MCP_HTTP_PATH/);
    }
  );

  it("rejects allowed hosts containing ports or unbracketed IPv6", () => {
    for (const hosts of ["mcp.example.com:3000", "2001:db8::1"]) {
      expect(() =>
        resolveHttpConfig({
          MCP_SERVER_TOKEN: "secret",
          MCP_HTTP_HOST: "0.0.0.0",
          MCP_ALLOWED_HOSTS: hosts,
        })
      ).toThrow(/MCP_ALLOWED_HOSTS/);
    }
  });

  it("accepts bracketed IPv6 in allowed hosts", () => {
    const config = resolveHttpConfig({
      MCP_SERVER_TOKEN: "secret",
      MCP_HTTP_HOST: "0.0.0.0",
      MCP_ALLOWED_HOSTS: "[2001:db8::1],mcp.example.com",
    });
    expect(config.allowedHosts).toEqual(["[2001:db8::1]", "mcp.example.com"]);
  });

  it.each(["abc", "0", "70000", "3.5"])(
    "rejects invalid port %s",
    (port) => {
      expect(() =>
        resolveHttpConfig({ MCP_SERVER_TOKEN: "secret", MCP_HTTP_PORT: port })
      ).toThrow(/MCP_HTTP_PORT/);
    }
  );

  it("requires a token by default", () => {
    expect(() => resolveHttpConfig({})).toThrow(/MCP_SERVER_TOKEN/);
  });

  it("allows MCP_NO_AUTH=true on a loopback host", () => {
    const config = resolveHttpConfig({ MCP_NO_AUTH: "true" });
    expect(config.token).toBeUndefined();
  });

  it("matches loopback hosts case-insensitively", () => {
    const config = resolveHttpConfig({
      MCP_NO_AUTH: "true",
      MCP_HTTP_HOST: "Localhost",
    });
    expect(config.token).toBeUndefined();
  });

  it("rejects MCP_NO_AUTH=true on a non-loopback host", () => {
    expect(() =>
      resolveHttpConfig({
        MCP_NO_AUTH: "true",
        MCP_HTTP_HOST: "0.0.0.0",
        MCP_ALLOWED_HOSTS: "mcp.example.com",
      })
    ).toThrow(/loopback/);
  });

  it("rejects MCP_NO_AUTH=true combined with MCP_ALLOWED_HOSTS", () => {
    expect(() =>
      resolveHttpConfig({
        MCP_NO_AUTH: "true",
        MCP_ALLOWED_HOSTS: "mcp.example.com",
      })
    ).toThrow(/MCP_ALLOWED_HOSTS/);
  });

  it("requires MCP_ALLOWED_HOSTS for non-loopback binds", () => {
    expect(() =>
      resolveHttpConfig({
        MCP_SERVER_TOKEN: "secret",
        MCP_HTTP_HOST: "0.0.0.0",
      })
    ).toThrow(/MCP_ALLOWED_HOSTS/);
  });

  it("parses MCP_ALLOWED_HOSTS as a trimmed comma-separated list", () => {
    const config = resolveHttpConfig({
      MCP_SERVER_TOKEN: "secret",
      MCP_HTTP_HOST: "0.0.0.0",
      MCP_ALLOWED_HOSTS: " mcp.example.com , localhost ",
    });
    expect(config.allowedHosts).toEqual(["mcp.example.com", "localhost"]);
  });
});
