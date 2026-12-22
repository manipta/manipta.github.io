import { Route, Routes } from "react-router-dom";
// "@dotlottie/react-player": "^1.6.19",
import Error404Component from "../components/ui/Error404Component";
import DrawingCanvas from "../components/main-canvas/DrawingCanvas";
import TwoPlayerDrawingRoom from "../components/drawing-room/TwoPlayerDrawingRoom";
import ModeSelect from "../components/main-menu/ModeSelect";
const FreeUserRoutes = () => {
  return (
    <>
      <Routes>
        <Route path="/" element={<ModeSelect />} />
        <Route path="/solo" element={<DrawingCanvas />} />
        <Route path="/room" element={<TwoPlayerDrawingRoom />} />
        <Route path="*" element={<Error404Component />} />
      </Routes>
    </>
  );
};

export default FreeUserRoutes;
