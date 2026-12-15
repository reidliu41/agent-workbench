import type { Command, Option } from "commander";

export const shells = ["bash", "zsh", "fish", "powershell"] as const;
type Scope = { path: string; words: string[]; options: Option[] };

// Only command definitions go into the script. Never emit runtime defaults or environment values.
function scopes(command: Command, path = "aw"): Scope[] {
  const help = command.createHelp();
  const children = help.visibleCommands(command);
  const words = [...children.map(child => child.name()), ...(command.registeredArguments[0]?.argChoices ?? [])];
  const result: Scope[] = [{ path, words, options: help.visibleOptions(command) }];
  for (const child of children) {
    const next = path + " " + child.name();
    if (child.name() === "help") {
      result.push({ path: next, words: words.filter(word => word !== "help"), options: [] });
    } else result.push(...scopes(child, next));
  }
  return result;
}

function values(option: Option) {
  if (option.long === "--duration") return ["30m", "1h", "2h", "1d"];
  if (option.long === "--host") return ["127.0.0.1", "localhost", "0.0.0.0"];
  return option.argChoices ?? [];
}

function fish(commands: Scope[]) {
  const lines = [`function __aw_scope
    set -l scope aw
    for word in (commandline -poc)[2..-1]
        string match -q -- '-*' "$word"; and break
        set scope "$scope $word"
    end
    test "$scope" = "$argv"
end
complete -c aw -f
complete -c agent-workbench -w aw`];
  for (const { path, words, options } of commands) {
    const base = `complete -c aw -n '__aw_scope ${path}'`;
    if (words.length) lines.push(`${base} -a '${words.join(" ")}'`);
    for (const option of options) {
      const flags = (option.short ? " -s " + option.short.slice(1) : "") + (option.long ? " -l " + option.long.slice(2) : "");
      const args = values(option);
      lines.push(base + flags + (option.required ? " -x" : "") + (args.length ? ` -a '${args.join(" ")}'` : ""));
    }
  }
  return lines.join("\n");
}

// Match the subcommand path up to the first option. A value-taking flag takes precedence.
function candidates(commands: Scope[]) {
  const result = new Map<string, string[]>();
  const takesValue = new Set<string>();
  for (const { path, words, options } of commands) {
    const choices = [...words];
    for (const option of options) {
      for (const flag of [option.short, option.long]) {
        if (!flag) continue;
        choices.push(flag);
        if (option.required) {
          takesValue.add(flag);
          result.set(path + " " + flag, values(option));
        }
      }
    }
    result.set(path, choices);
  }
  return { entries: [...result], takesValue: [...takesValue] };
}

function unix(commands: Scope[], zsh: boolean) {
  const { entries, takesValue } = candidates(commands);
  const cases = entries.map(([key, choices]) =>
    `    '${key}') choices='${choices.join(" ")}' ;;`).join("\n");
  return `_agent_workbench_complete() {
  local key=aw word prev choices='' i
  for ((i=${zsh ? "2; i<CURRENT" : "1; i<COMP_CWORD"}; i++)); do
    word=${zsh ? '"$words[i]"' : '"${COMP_WORDS[i]}"'}
    [[ $word == -* ]] && break
    key="$key $word"
  done
  prev=${zsh ? '"$words[CURRENT-1]"' : '"${COMP_WORDS[COMP_CWORD-1]}"'}
  case "$prev" in ${takesValue.join("|")}) key="$key $prev" ;; esac
  case "$key" in
${cases}
  esac
  ${zsh ? '[[ -n $choices ]] && compadd -- ${=choices}' : 'COMPREPLY=( $(compgen -W "$choices" -- "${COMP_WORDS[COMP_CWORD]}") )'}
}
${zsh ? "compdef _agent_workbench_complete aw agent-workbench" : "complete -F _agent_workbench_complete aw agent-workbench"}`;
}

function powershell(commands: Scope[]) {
  const { entries, takesValue } = candidates(commands);
  const cases = entries.map(([key, choices]) =>
    `        '${key}' { '${choices.join(" ")}' }`).join("\n");
  return `Register-ArgumentCompleter -Native -CommandName aw,agent-workbench -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)
    $prior = @($commandAst.CommandElements | Select-Object -Skip 1 | Where-Object { $_.Extent.EndOffset -lt $cursorPosition })
    $key = 'aw'
    foreach ($item in $prior) {
        if ($item.Extent.Text.StartsWith('-')) { break }
        $key += ' ' + $item.Extent.Text
    }
    if ($prior.Count -and $prior[-1].Extent.Text -in @('${takesValue.join("', '")}')) { $key += ' ' + $prior[-1].Extent.Text }
    $choices = switch ($key) {
${cases}
    }
    foreach ($item in ($choices -split ' ')) {
        if ($item -and $item.StartsWith($wordToComplete)) {
            [System.Management.Automation.CompletionResult]::new($item, $item, 'ParameterValue', $item)
        }
    }
}`;
}

export function completionScript(command: Command, shell: typeof shells[number]) {
  const commands = scopes(command);
  if (shell === "fish") return fish(commands);
  if (shell === "powershell") return powershell(commands);
  return unix(commands, shell === "zsh");
}
