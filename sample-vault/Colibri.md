# Colibri in notes

Code blocks marked `colibri` run right here. Click **Run** at the top right of a block, or press `Ctrl+Enter` with the cursor inside it: the output appears under the block (it is not saved in the note). Select any text and press `Ctrl+Enter` to run just that, in the console. The `vault` module reads and writes notes of this vault; nothing else on your computer is reachable.

## Hello

```colibri
let name = "Quartz"
print("Hello from a note, {name}!")
```

## How many notes?

```colibri
import vault

let notes = vault.list("") or []
print("{notes.len()} notes in this vault")
```

## The tags of the vault

```colibri
import regex
import vault

fn main() {
    let tag = regex.compile("#[A-Za-z][A-Za-z0-9_/-]*").expect("a valid pattern")
    let counts = Map[str, int]()
    for path in vault.list("") or [] {
        let text = vault.read(path) or { continue }
        for m in tag.find_all(text) {
            counts[m.text] = counts.get_or(m.text, 0) + 1
        }
    }
    for t in counts.keys().sorted() {
        print("{t}  {counts[t]}")
    }
}
```

## Write a note

This one creates `Note index.md` with a link to every note. Writes can be turned off in Settings > Colibri.

```colibri
import vault

fn main() -> Result[()] {
    let notes = vault.list("") or []
    let mut text = "# Note index\n\n"
    for path in notes {
        text += "- [[{path.replace(".md", "")}]]\n"
    }
    vault.write("Note index.md", text)?
    print("wrote Note index.md with {notes.len()} links")
    return ok(())
}
```

## Errors show up too

```colibri
let xs = [1, 2, 3]
print(xs[7])
```

#colibri
