# Neovim

**Tested with:** _not tested yet_ (fill in Neovim and nvim-lspconfig version)

Requires Neovim 0.11 or later for `vim.lsp.config`. [nvim-lspconfig](https://github.com/neovim/nvim-lspconfig) is
optional: it has no `avenx` entry, so the configuration below is complete on its own. For Neovim 0.10 with
nvim-lspconfig, see [the end of this page](#neovim-010-with-nvim-lspconfig).

Install the server first: `npm i -g avenx-language-server` (see the [overview](README.md#install)).

## 1. File type detection

Put this in `init.lua` (or `~/.config/nvim/filetype.lua`). Patterns are checked before extensions, so these files are
not opened as `javascript` / `css`:

```lua
vim.filetype.add({
  pattern = {
    ['.+%.component%.js'] = 'avenx',
    ['.+%.page%.js'] = 'avenx',
    ['.+%.bridge%.js'] = 'avenx',
    ['.+%.guard%.js'] = 'avenx',
    ['.+%.component%.css'] = 'avenx',
    ['.+%.page%.css'] = 'avenx',
  },
})
```

`avenx.config.json` keeps the file type `json`.

Check with `:set filetype?` in a component: it must print `filetype=avenx`.

## 2. Highlighting (optional)

Until there is an Avenx tree-sitter grammar, highlight Avenx files with the HTML parser (`:TSInstall html` with
nvim-treesitter):

```lua
vim.treesitter.language.register('html', 'avenx')
vim.api.nvim_create_autocmd('FileType', {
  pattern = 'avenx',
  callback = function(args)
    pcall(vim.treesitter.start, args.buf, 'html')
  end,
})
```

The server's semantic tokens are applied on top automatically.

## 3. Language server

```lua
vim.lsp.config('avenx', {
  cmd = { 'avenx-language-server', '--stdio' },
  filetypes = { 'avenx', 'json' },
  -- Attach to avenx files and to avenx.config.json, not to every JSON file.
  root_dir = function(bufnr, on_dir)
    local name = vim.fs.basename(vim.api.nvim_buf_get_name(bufnr))
    if vim.bo[bufnr].filetype == 'json' and name ~= 'avenx.config.json' then
      return
    end
    on_dir(vim.fs.root(bufnr, { 'avenx.config.json', 'package.json', '.git' }))
  end,
  init_options = {
    logLevel = 'info',
    useWorkspaceAvenxCore = true,
  },
  settings = {
    avenx = {
      diagnostics = {
        accessibility = true,
        componentTagNaming = true,
      },
    },
  },
})

vim.lsp.enable('avenx')
```

On Windows, if the server does not start, use
`cmd = { 'cmd.exe', '/c', 'avenx-language-server', '--stdio' }`.

## Check

Open a `.component.js` file of a project and run `:checkhealth vim.lsp` (or `:LspInfo` with nvim-lspconfig): the
client `avenx` is attached. Hover a state key with `K`; diagnostics appear as you type. In an `<action>` body, type `console.`: JavaScript completion offers `log`, `warn`, … (the very first time, a moment later: the server loads TypeScript on that request). Signature help: `<C-s>` in insert mode (Neovim 0.10+) inside the parentheses of a call. Server logs are in
`:lua vim.cmd.edit(vim.lsp.get_log_path())`; set `logLevel = 'debug'` for more.

## Neovim 0.10 with nvim-lspconfig

```lua
local configs = require('lspconfig.configs')
if not configs.avenx then
  configs.avenx = {
    default_config = {
      cmd = { 'avenx-language-server', '--stdio' },
      filetypes = { 'avenx', 'json' },
      root_dir = function(fname)
        if vim.fs.basename(fname):match('%.json$') and vim.fs.basename(fname) ~= 'avenx.config.json' then
          return nil
        end
        return require('lspconfig.util').root_pattern('avenx.config.json', 'package.json', '.git')(fname)
      end,
      init_options = { logLevel = 'info', useWorkspaceAvenxCore = true },
      settings = { avenx = { diagnostics = { accessibility = true, componentTagNaming = true } } },
    },
  }
end
require('lspconfig').avenx.setup({})
```

The file type detection of step 1 is needed here as well.
