import Foundation

/// What the autocomplete offers and the argument hint shows.
public struct FormulaFunction: Hashable, Sendable, Identifiable {
  public var name: String
  /// `[optional]`, `…` for "and more".
  public var arguments: [String]
  public var summary: String
  public var id: String { name }

  private init(_ name: String, _ arguments: String, _ summary: String) {
    self.name = name
    self.arguments = arguments.isEmpty ? [] : arguments.components(separatedBy: ", ")
    self.summary = summary
  }

  public static let all: [FormulaFunction] = [
    .init("SUM", "number1, [number2], …", "Adds numbers"),
    .init("AVERAGE", "number1, [number2], …", "The average of numbers"),
    .init("MIN", "number1, [number2], …", "The smallest number"),
    .init("MAX", "number1, [number2], …", "The largest number"),
    .init("COUNT", "value1, [value2], …", "How many numbers there are"),
    .init("COUNTA", "value1, [value2], …", "How many cells are not empty"),
    .init("COUNTBLANK", "range", "How many cells are empty"),
    .init("COUNTIF", "range, criteria", "How many cells meet a condition, like \">10\" or \"tea\""),
    .init("SUMIF", "range, criteria, [sum_range]", "Adds the cells that meet a condition"),
    .init("AVERAGEIF", "range, criteria, [average_range]", "The average of the cells that meet a condition"),
    .init("PRODUCT", "number1, [number2], …", "Multiplies numbers"),
    .init("MEDIAN", "number1, [number2], …", "The middle number"),
    .init("ROUND", "number, [digits]", "Rounds to a number of digits"),
    .init("ROUNDUP", "number, [digits]", "Rounds away from zero"),
    .init("ROUNDDOWN", "number, [digits]", "Rounds toward zero"),
    .init("INT", "number", "Rounds down to a whole number"),
    .init("TRUNC", "number, [digits]", "Cuts off the decimals"),
    .init("FLOOR", "number, [significance]", "Rounds down to a multiple of significance"),
    .init("CEILING", "number, [significance]", "Rounds up to a multiple of significance"),
    .init("ABS", "number", "The number without its sign"),
    .init("SIGN", "number", "1, 0 or -1 by the sign of the number"),
    .init("MOD", "number, divisor", "The remainder of a division"),
    .init("POWER", "number, power", "A number raised to a power"),
    .init("SQRT", "number", "The square root"),
    .init("EXP", "number", "e raised to a power"),
    .init("LN", "number", "The natural logarithm"),
    .init("LOG", "number, [base]", "The logarithm (base 10 unless given)"),
    .init("LOG10", "number", "The base-10 logarithm"),
    .init("PI", "", "The number π"),
    .init("IF", "condition, value_if_true, [value_if_false]", "One value if a condition holds, another if not"),
    .init("IFERROR", "value, value_if_error", "A value, or another one if it is an error"),
    .init("AND", "logical1, [logical2], …", "TRUE if all are true"),
    .init("OR", "logical1, [logical2], …", "TRUE if any is true"),
    .init("NOT", "logical", "The opposite of a logical value"),
    .init("CONCAT", "text1, [text2], …", "Joins text"),
    .init("LEN", "text", "The number of characters"),
    .init("LEFT", "text, [count]", "The first characters"),
    .init("RIGHT", "text, [count]", "The last characters"),
    .init("MID", "text, start, count", "Characters from the middle"),
    .init("UPPER", "text", "Text in capitals"),
    .init("LOWER", "text", "Text in lower case"),
    .init("TRIM", "text", "Text without extra spaces"),
    .init("VALUE", "text", "The number written in text"),
  ]

  private static let aliases = ["AVG": "AVERAGE", "POW": "POWER", "CEIL": "CEILING", "CONCATENATE": "CONCAT"]

  private static let byName: [String: FormulaFunction] = {
    var known = Dictionary(uniqueKeysWithValues: all.map { ($0.name, $0) })
    for (alias, name) in aliases {
      known[alias] = known[name]
      known[alias]?.name = alias
    }
    return known
  }()

  public static func named(_ name: String) -> FormulaFunction? { byName[name.uppercased()] }

  /// Which of the arguments the one at `index` is: the last one before a `…`
  /// stands for all the rest.
  public func activeArgument(_ index: Int) -> Int? {
    guard let last = arguments.last else { return nil }
    let isOpenEnded = last == "…"
    let end = arguments.count - (isOpenEnded ? 2 : 1)
    return index <= end ? index : isOpenEnded ? end : nil
  }
}
