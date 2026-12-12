# Commander MCP App source previews

These PNGs render the actual workspace and devices HTML resources in Chromium.
The banner identifies an isolated local host fixture and synthetic data; these
are not screenshots of a deployed gateway or a signed-in ChatGPT session.

| View      | Desktop, light theme             | Mobile, dark theme              |
| --------- | -------------------------------- | ------------------------------- |
| Workspace | [960×620](workspace-desktop.png) | [390×844](workspace-mobile.png) |
| Devices   | [960×620](devices-desktop.png)   | [390×844](devices-mobile.png)   |

## Reproduce

From the repository root, provide an explicitly installed Playwright module and
browser executable. The renderer does not download a browser, reuse a user
profile or contact an external service.

```sh
COMMANDER_TEST_PLAYWRIGHT_MODULE=/absolute/path/to/playwright-core/index.mjs \
COMMANDER_TEST_BROWSER=/absolute/path/to/chromium \
node docs/showcase/commander-mcp-apps/render-preview.mjs
```

The recorded run used Playwright Core 1.65.2 and the Chromium version in
[render-evidence.json](render-evidence.json). Every run rewrites the four PNGs
and receipt. The receipt includes the exact SHA-256 of each source HTML file.

The fixture implements the negotiated MCP Apps 2026-01-26 host handshake and
advertises object-valued `serverTools`. It delivers synthetic tool results,
answers only the actual source view's fixed read-only refresh request, sends a
dynamic safe-area update, and then requests teardown.

Each case asserts:

- The source view initializes and enables its visible refresh control.
- The refresh uses the expected tool and, for workspace inspection, the same
  explicit device and root.
- A long explicit device ID stays within the viewport.
- Initial safe-area values are applied and later inset changes report the new
  rendered height.
- Teardown is acknowledged, disables refresh and hides the snapshot.
- No page exception or resource request occurs.

Both themes and viewport sizes were visually inspected. Actual host consent,
tool access and ChatGPT UI acceptance require their own live evidence.
