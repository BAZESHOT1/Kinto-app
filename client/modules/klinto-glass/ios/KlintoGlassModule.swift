import ExpoModulesCore
import UIKit

public class KlintoGlassModule: Module {
  public func definition() -> ModuleDefinition {
    Name("KlintoGlass")

    // Стекло есть только в iOS 26 и в сборке, собранной с её SDK.
    Constants([
      "isAvailable": KlintoGlassView.isAvailable
    ])

    View(KlintoGlassView.self) {
      Prop("radius") { (view: KlintoGlassView, radius: Double?) in
        view.radius = CGFloat(radius ?? 0)
      }
      Prop("clear") { (view: KlintoGlassView, clear: Bool?) in
        view.clear = clear ?? false
      }
      Prop("interactive") { (view: KlintoGlassView, interactive: Bool?) in
        view.interactive = interactive ?? false
      }
      Prop("tint") { (view: KlintoGlassView, tint: UIColor?) in
        view.glassTint = tint
      }
      Prop("scheme") { (view: KlintoGlassView, scheme: String?) in
        view.overrideUserInterfaceStyle = scheme == "light" ? .light : scheme == "dark" ? .dark : .unspecified
      }
      OnViewDidUpdateProps { (view: KlintoGlassView) in
        view.apply()
      }
    }
  }
}

final class KlintoGlassView: ExpoView {
  static var isAvailable: Bool {
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) { return true }
    #endif
    return false
  }

  private let effectView = UIVisualEffectView()
  var radius: CGFloat = 0
  var clear = false
  var interactive = false
  var glassTint: UIColor?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    // Стекло лежит фоном под содержимым React и касания не перехватывает.
    isUserInteractionEnabled = false
    effectView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    effectView.frame = bounds
    addSubview(effectView)
  }

  func apply() {
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      let effect = UIGlassEffect(style: clear ? .clear : .regular)
      effect.isInteractive = interactive
      effect.tintColor = glassTint
      effectView.effect = effect
      effectView.cornerConfiguration = .corners(radius: .fixed(Double(radius)))
      return
    }
    #endif
    effectView.effect = UIBlurEffect(style: .systemMaterial)
    effectView.layer.cornerRadius = radius
    effectView.clipsToBounds = true
  }
}
