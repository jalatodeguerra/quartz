# Formatting

Live preview renders *italics*, **bold**, ~~strikethrough~~, `inline code` and links as you write. Put the cursor on a line to see (and edit) its markdown. Link to a note like [[Welcome]], or to one that does not exist yet like [[Quick capture]]. Ctrl+click opens a link: a web address such as [the Colibri project](https://github.com/jalatodeguerra/Colibri) opens in your browser.

## Lists and tasks

- A bullet list
  - with a nested item
  - and another one
- Press Tab to nest an item, Shift+Tab to go back out

1. Numbered lists
2. keep their numbers

- [ ] Write the first note
- [x] Open the sample vault
- [ ] Try the `/` menu on an empty line

## Quotes and callouts

> A note is just text with a name.

> [!note] A callout
> Callouts are quotes that start with `[!type]`. This one is a note.

> [!tip] Tip
> Type `/` on an empty line to insert a table, a callout, a code block and more.

> [!info]
> A callout without a title shows its type.

> [!warning] Careful
> Folding a heading hides everything under it, up to the next heading of the same level.

> [!danger] Danger zone
> Deleting a note moves it to the vault's `.trash` folder.

> [!success] Done
> All of the types have their own colour and icon.

> [!question]- Is this callout folded?
> Yes: `[!question]-` starts folded. Click the arrow in the margin to open it.

## Code

```colibri
/// Counts the words of a note.
fn word_count(text: str) -> int {
    let mut n = 0
    for w in text.split(" ") {
        if w != "" and not w.starts_with("#") {
            n += 1
        }
    }
    return n
}

fn main() {
    let name = "Quartz"
    print("Hello, {name}! {{literal braces}} and {word_count("a b c") + 1}")
}
```

```js
const greet = (name) => `Hello, ${name}!`;
console.log(greet("Quartz"), 42, true);
```

```python
def greet(name: str) -> str:
    return f"Hello, {name}!"  # a comment
```

## Table

| Feature | Shortcut | Status |
| --- | :---: | ---: |
| Quick switcher | `Ctrl+O` | done |
| **Live preview** | n/a | *new* |
| Fold headings | `Ctrl+Shift+[` | done |

## Images

An image from the vault, by path:

![Quartz facets](Attachments/quartz.png)

And by name with the wikilink form:

![[quartz.png]]

---

## Folding

Fold this section with the arrow that appears next to the heading when you hover it.

### A subsection

Everything under a heading folds with it.

- Lists with nested items fold too
  - like this one
