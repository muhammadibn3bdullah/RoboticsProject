# حالة تكامل Pathfinder + RoboRoute Sentinel

تاريخ المراجعة: 14 ديسمبر 2026

## النتيجة

تم تجهيز Pathfinder ليدعم اختيار Ground Robot أو Quadcopter Drone كما كان، وأضيفت له مسارات تكامل مستقلة:

- **Ground Robot:** مصدر ROS 2/Nav2 bridge، ونموذج Gazebo Harmonic لروبوت Differential Drive مع LiDAR، وملحق Costmap يقرأ مناطق الخطر من RoboRoute Sentinel.
- **Drone:** مصدر ROS 2/PX4 SITL bridge، والتحقق من مسار الدرون وارتفاعه، وتحويل إحداثيات ENU إلى PX4 local NED.
- **IoT:** RoboRoute Sentinel، وهو مشروع CS412 أصلي وليس واحدًا من الأفكار العشر المقترحة. يتكون من ESP32 Node A، وESP32 Node B، وESP32 Gateway مستقل، وتتواصل جميعها عبر MQTT.

## كيف يعمل النظام الكامل؟

1. ترسل Node A بيانات المسافة ووجود الأشخاص ومفتاح الطوارئ.
2. ترسل Node B قيمة تماسك السطح المحاكاة ومفتاح سلامة الهبوط.
3. يتحقق Gateway من المخطط والهوية وSession ID والتسلسل والنطاقات، ويكتشف البيانات القديمة، ثم يصنف المناطق إلى CLEAR أو CAUTION أو BLOCKED أو UNKNOWN.
4. ينشر Gateway خريطة `roboroute.riskmap.v1` وأوامر المشغلات عبر MQTT.
5. يستقبل Pathfinder الخريطة ويحوّلها إلى خلايا محظورة وتكاليف للروبوت الأرضي، أو نطاقات خطر حسب الارتفاع للدرون.
6. بعد التخطيط، يمكن إرسال `pathfinder.mission.v1` بوحدات المتر وإطار ENU إلى Bridge المناسب.
7. يتولى Nav2 قيادة الروبوت الأرضي في Gazebo، بينما يتولى PX4 SITL التحكم في الدرون.

## قرارات الأمان

- `PAUSE` يعني إيقافًا عامًا لكل تخطيط أو مهمة، وليس حظر المناطق المعروفة فقط.
- لا تقبل جسور Nav2 وPX4 مهمة جديدة دون خريطة Gateway صالحة وحديثة.
- فقدان تحديث الخريطة لأكثر من خمس ثوانٍ يؤدي إلى fail-closed؛ Nav2 يلغي الهدف وPX4 يطلب Hold.
- يتحقق جسر PX4 من تقاطع مقاطع المسار المستمرة مع نطاقات المخاطر الرأسية، وليس نقاط Waypoint فقط.
- PX4 bridge يبدأ في Dry-run ولا يرسل أمر ARM في أي وضع.
- رسائل المهمة من Pathfinder محدودة بمعدل إرسال لا يتجاوز رسالة كل 1.1 ثانية لكل topic.
- لكل ESP32 Session ID جديد عند الإقلاع، حتى يستطيع Gateway إعادة ضبط sequence window بعد reboot دون تعطيل العقدة.

## نتائج الاختبارات المحلية

آخر تشغيل نهائي لـ `npm run test:all` نجح بالأعداد التالية:

| المجموعة | الاختبارات |
|---|---:|
| Pathfinder JavaScript (المخطط + عقود MQTT وترميز الرسائل) | 73 |
| RoboRoute Sentinel Gateway | 10 |
| Ground / Nav2 bridge policy and math | 10 |
| PX4 bridge policy and math | 15 |
| **الإجمالي** | **108 / 108** |

تشمل الفحوص الإضافية ترجمة ملفات Python، وفحص صياغة JavaScript، وقراءة ملفات JSON وXML/SDF. هذه اختبارات منطق وعقود برمجية؛ لا تعني أن محاكيات ROS/Gazebo/PX4 نفسها تم تشغيلها.

## تشغيل سلسلة Wokwi محليًا (بدون Wokwi)

الأمر `npm run sim:iot` يشغّل ملفات Firmware الثلاثة نفسها (`main.py` لكل عقدة وللبوابة) على الكمبيوتر عبر وسيط `broker.emqx.io` الحقيقي، مع تعويض الحساسات فقط بقيم من ملف تحكم. آخر تشغيل أعطى: رسالة UNKNOWN ثم BLOCKED عند العائق، CLEAR عند الأمان، CAUTIOUS بعد أمر المشغّل من المتصفح، والـGateway نشر أوامر CLEAR/CAUTION للعقدتين. هذا يثبت مسار Wokwi ← الوسيط ← المتصفح، لكنه لا يغني عن تشغيل Wokwi نفسه لتسجيل نتائج الاختبارات الثمانية.

## ما لم يتم اختباره في بيئة التطوير

الأدوات `ros2` و`gz` و`colcon` و`MicroXRCEAgent` غير مثبتة في بيئة البناء الحالية. لذلك لم يتم تنفيذ `colcon build` أو تشغيل Gazebo أو PX4 SITL، ولم يتم اختبار طبقة C++ الخاصة بـNav2 داخل Costmap حقيقية. كذلك ملفات Wokwi الثلاثة جاهزة للاستيراد، لكن لم يتم إنشاء مشاريعها السحابية أو روابطها العامة، ولم تسجل نتائج تشغيل Wokwi الفعلية.

AirSim لم يُنفذ. يوجد ملف تصميم يوضح كيف يمكن إضافة Adapter له لاحقًا بعد استقرار عقد Gazebo/mission.

## بيئة التشغيل المستهدفة

خط الأساس الذي تستهدفه تعليمات المشروع هو Ubuntu 24.04 + ROS 2 Jazzy + Gazebo Harmonic. ما زالت هذه تركيبة LTS متوافقة؛ وثائق Gazebo الحالية تعرض كذلك إصدارًا أحدث للمستخدمين الجدد، وتذكر Jazzy/Harmonic كتركيبة LTS سابقة يمكن الاستمرار عليها. يجب اختيار PX4 firmware و`px4_msgs` من إصدارات متوافقة وعدم خلط تعريفات رسائل مختلفة.

- Ground: اتبع `integrations/ros2_ground/README.md` لبناء الحزم وتشغيل عالم Gazebo وربط Nav2 وCostmap.
- Drone: اتبع `integrations/px4_drone/README.md` لتشغيل PX4 SITL وMicro XRCE-DDS وBridge في Dry-run أولًا.
- IoT: اتبع `integrations/iot_roboroute_sentinel/README.md` لإنشاء مشاريع Wokwi الثلاثة وتحديث team topic prefix وتسجيل نتائج الاختبارات الفعلية.

## التسليم المطلوب من الفريق

1. استبدال `team_demo_7f31` ببادئة MQTT فريدة في كل عقدة والـGateway وواجهة Pathfinder وLaunch arguments.
2. إنشاء ثلاثة Wokwi projects عامة منفصلة من مجلدات `node_obstacle` و`node_surface` و`gateway`، ثم وضع الروابط الفعلية في `WOKWI_LINKS_TO_FILL.txt`.
3. تشغيل سيناريوهات Wokwi، وملء Actual Result بالنتيجة المرصودة، لا بنتيجة متوقعة.
4. تشغيل اختبارات Gazebo/Nav2 وPX4 SITL في البيئة المستهدفة إذا كان ذلك ضمن عرض التكامل، والبدء دائمًا بـDry-run.
5. إكمال أسماء ومساهمات أعضاء الفريق الحقيقية في التقرير.
6. تجميع مصادر Wokwi، الروابط، تقرير PDF، الفيديو، وملفات العرض في مجلد Google Drive بصلاحية Anyone with the link - Viewer.

## اختبار محلي

من جذر المشروع:

```bash
npm run test:all
python3 -m http.server 4173
```

افتح `http://localhost:4173` لتشغيل Pathfinder. اختبار `npm run test:all` لا يشغّل خدمات Wokwi أو ROS 2 أو Gazebo أو PX4؛ إنه يشغّل اختبارات الوحدات والتحقق من العقود فقط.
