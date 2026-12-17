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
        view.invalidateEffect()
      }
      Prop("tint") { (view: KlintoGlassView, tint: UIColor?) in
        view.glassTint = tint
        view.invalidateEffect()
      }
      Prop("scheme") { (view: KlintoGlassView, scheme: String?) in
        view.overrideUserInterfaceStyle = scheme == "light" ? .light : scheme == "dark" ? .dark : .unspecified
        view.invalidateEffect()
      }
      // Прогрессивная маска края: непрозрачно у края экрана, прозрачно к внутренней границе.
      Prop("fade") { (view: KlintoGlassView, fade: String?) in
        view.fade = (fade == "top" || fade == "bottom" || fade == "left" || fade == "right") ? fade : nil
        view.setNeedsLayout()
      }
      // "glass" (по умолчанию) — нативное стекло iOS 26, если доступно; "blur" — обычный материал.
      Prop("material") { (view: KlintoGlassView, material: String?) in
        view.material = material == "blur" ? .blur : .glass
        view.invalidateEffect()
      }
      OnViewDidUpdateProps { (view: KlintoGlassView) in
        view.requestApply()
      }
    }
  }
}

enum KlintoGlassMaterial {
  case glass
  case blur
}

final class KlintoGlassView: ExpoView {
  static var isAvailable: Bool {
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      // На ранних бетах iOS 26 инициализатор UIGlassEffect падал на части устройств:
      // проверяем сам класс, прежде чем его создавать.
      return NSClassFromString("UIGlassEffect") != nil
    }
    #endif
    return false
  }

  private let effectView = UIVisualEffectView()
  private let fadeMask = CAGradientLayer()
  /** Эффект уже реально установлен в видимом окне. */
  private var installed = false
  /** Кэш применённого радиуса: не дёргаем cornerConfiguration на каждом layout. */
  private var appliedRadius: CGFloat = -1
  private var retryAttempt = 0
  private var retryScheduled = false
  var radius: CGFloat = 0
  var clear = false
  var glassTint: UIColor?
  var fade: String?
  var material: KlintoGlassMaterial = .glass

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    // Стекло лежит фоном под содержимым React и касания не перехватывает.
    isUserInteractionEnabled = false
    effectView.isUserInteractionEnabled = false
    // React-дети вставляются в начало списка subviews: стекло не должно оказаться над ними.
    effectView.layer.zPosition = -1
    effectView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(effectView)
    fadeMask.startPoint = CGPoint(x: 0.5, y: 0)
    fadeMask.endPoint = CGPoint(x: 0.5, y: 1)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    effectView.frame = bounds
    installIfNeeded()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    retryAttempt = 0
    if window == nil {
      // Живое стекло, снятое с окна, оставляло состояние на супервью и ломало
      // следующие стеклянные вью: гасим эффект и маску при уходе.
      effectView.effect = nil
      layer.mask = nil
      installed = false
    } else {
      setNeedsLayout()
      scheduleRetry()
    }
  }

  func requestApply() {
    setNeedsLayout()
    scheduleRetry()
  }

  /** Параметры эффекта изменились (material/clear/tint/scheme): пересобрать стекло. */
  func invalidateEffect() {
    installed = false
    retryAttempt = 0
    effectView.effect = nil
    setNeedsLayout()
    scheduleRetry()
  }

  /**
   * UIKit молча пропускает установку стекла, если вью ещё не разложена или её
   * предки прозрачны (анимация входа), и сам повторно её не ставит. Пробуем в
   * layoutSubviews и несколько раз с нарастающей паузой после смены props/окна.
   */
  private func scheduleRetry() {
    guard !installed, !retryScheduled, window != nil else { return }
    // Бюджет повторов кончился, а стекло так и не встало (например, долгая
    // анимация презентации Modal): не оставляем поверхность пустой —
    // показываем обычный материал, как на старой iOS.
    if retryAttempt >= 6 {
      installFallbackBlur()
      return
    }
    retryScheduled = true
    let delay = min(0.35 * pow(2, Double(retryAttempt)), 4)
    retryAttempt += 1
    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
      guard let self else { return }
      self.retryScheduled = false
      guard !self.installed, self.window != nil else { return }
      self.setNeedsLayout()
      self.scheduleRetry()
    }
  }

  /** Последний шанс: обычный UIBlurEffect, если нативное стекло не установилось. */
  private func installFallbackBlur() {
    guard !installed else { return }
    applyMaskAndCorners()
    installed = true
    effectView.effect = UIBlurEffect(style: .systemMaterial)
  }

  /** Суммарная прозрачность предков (учитывая идущую анимацию) — так же решает UIKit. */
  private var ancestorsVisible: Bool {
    if isHidden || alpha <= 0.02 { return false }
    var opacity: CGFloat = 1
    var view: UIView? = superview
    while let v = view {
      if v.isHidden { return false }
      // У анимируемого слоя берём фактическую (presentation) прозрачность,
      // иначе модель уже равна конечной 1 и анимация не учитывалась бы.
      opacity *= (v.layer.presentation()?.opacity).map { CGFloat($0) } ?? v.alpha
      view = v.superview
    }
    return opacity > 0.02
  }

  private func installIfNeeded() {
    if installed {
      applyMaskAndCorners()
      return
    }
    guard window != nil, bounds.width > 0, bounds.height > 0, ancestorsVisible else {
      // Геометрия/видимость ещё не готовы: ждём следующего layout или retry.
      scheduleRetry()
      return
    }
    applyMaskAndCorners()
    installed = true
    effectView.effect = nil
    #if compiler(>=6.2)
    if #available(iOS 26.0, *), material == .glass, KlintoGlassView.isAvailable {
      let effect = UIGlassEffect(style: clear ? .clear : .regular)
      effect.tintColor = glassTint
      effectView.effect = effect
      return
    }
    #endif
    effectView.effect = UIBlurEffect(style: .systemMaterial)
  }

  private func applyMaskAndCorners() {
    effectView.frame = bounds
    if let fade {
      fadeMask.frame = bounds
      let opaque = UIColor.black.cgColor
      let soft = UIColor.black.withAlphaComponent(0.75).cgColor
      let lighter = UIColor.black.withAlphaComponent(0.35).cgColor
      let clearColor = UIColor.clear.cgColor
      // Прогрессивная маска: непрозрачно у края экрана, прозрачно к внутренней границе.
      // top/bottom — вертикальная рампа, left/right — горизонтальная.
      if fade == "top" {
        fadeMask.startPoint = CGPoint(x: 0.5, y: 0)
        fadeMask.endPoint = CGPoint(x: 0.5, y: 1)
        fadeMask.colors = [opaque, soft, lighter, clearColor]
      } else if fade == "bottom" {
        fadeMask.startPoint = CGPoint(x: 0.5, y: 0)
        fadeMask.endPoint = CGPoint(x: 0.5, y: 1)
        fadeMask.colors = [clearColor, lighter, soft, opaque]
      } else if fade == "left" {
        fadeMask.startPoint = CGPoint(x: 0, y: 0.5)
        fadeMask.endPoint = CGPoint(x: 1, y: 0.5)
        fadeMask.colors = [opaque, soft, lighter, clearColor]
      } else {
        fadeMask.startPoint = CGPoint(x: 0, y: 0.5)
        fadeMask.endPoint = CGPoint(x: 1, y: 0.5)
        fadeMask.colors = [clearColor, lighter, soft, opaque]
      }
      fadeMask.locations = [0, 0.35, 0.7, 1]
      // Маска на своей вью, а не на effectView: cornerConfiguration стекла
      // (iOS 26) может жить отдельно и не перетирать градиент.
      layer.mask = fadeMask
    } else {
      layer.mask = nil
    }
    guard radius != appliedRadius else { return }
    appliedRadius = radius
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      effectView.cornerConfiguration = .corners(radius: .fixed(Double(radius)))
      return
    }
    #endif
    effectView.layer.cornerRadius = radius
    effectView.clipsToBounds = true
  }
}
