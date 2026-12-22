import { useNavigate } from "react-router-dom";
import { chalkDusterTheme } from "../../game-theme/chalk-duster/chalk-duster-theme";
import { MdPerson, MdPeople } from "react-icons/md";

const ModeSelect = () => {
  const navigate = useNavigate();

  return (
    <div className="min-h-screen w-full bg-black text-white flex items-center justify-center p-4 sm:p-8">
      <div
        className="w-full max-w-3xl rounded-xl shadow-[10px_10px_15px_rgba(0,0,0,0.8)] flex flex-col items-center justify-center relative overflow-hidden"
        style={{
          background: `url(${chalkDusterTheme.board})`,
          border: "12px solid #bc8c5c",
          minHeight: "60vh",
        }}
      >
        <div className="absolute inset-0 bg-black/20 pointer-events-none"></div>

        <div className="relative z-10 w-full flex flex-col items-center justify-center p-8">
          <div className="mb-12 text-center">
            <h1
              className="text-5xl sm:text-6xl md:text-7xl font-bold tracking-wider mb-2"
              style={{
                fontFamily: "'Comic Sans MS', 'Chalkboard SE', sans-serif",
                color: "#f8f9fa",
                textShadow:
                  "2px 2px 4px rgba(0,0,0,0.5), -1px -1px 0 #fff, 1px -1px 0 #fff, -1px 1px 0 #fff, 1px 1px 0 #fff",
                opacity: 0.9,
              }}
            >
              Canvas
            </h1>
            <p
              className="font-bold italic text-xs text-end pr-8"
              style={{
                fontFamily: "'Comic Sans MS', 'Chalkboard SE', sans-serif",
                color: "#f8f9fa",
              }}
            >
              by ManiWare
            </p>
            <p
              className="text-xl sm:text-2xl text-gray-300 italic"
              style={{
                fontFamily: "'Comic Sans MS', 'Chalkboard SE', sans-serif",
              }}
            >
              Draw, share, and collaborate
            </p>
          </div>

          <div className="grid gap-6 w-full max-w-md">
            <button
              className="group relative w-full overflow-hidden rounded-xl bg-gray-900/60 border-2 border-blue-400/50 hover:border-blue-400 px-6 py-5 text-left transition-all duration-300 transform hover:-translate-y-1 hover:shadow-[0_0_20px_rgba(96,165,250,0.4)]"
              onClick={() => navigate("/solo")}
            >
              <div className="absolute inset-0 bg-gradient-to-r from-blue-600/20 to-transparent opacity-0 group-hover:opacity-100 transition-opacity"></div>
              <div className="relative z-10 flex items-center gap-4">
                <div className="p-3 bg-blue-500/20 rounded-lg text-blue-400 group-hover:scale-110 transition-transform">
                  <MdPerson size={32} />
                </div>
                <div>
                  <div className="text-2xl font-bold text-gray-100 font-sans tracking-wide">
                    Solo Canvas
                  </div>
                  <div className="text-sm text-blue-200 mt-1">
                    Open your personal drawing board
                  </div>
                </div>
              </div>
            </button>

            <button
              className="group relative w-full overflow-hidden rounded-xl bg-gray-900/60 border-2 border-emerald-400/50 hover:border-emerald-400 px-6 py-5 text-left transition-all duration-300 transform hover:-translate-y-1 hover:shadow-[0_0_20px_rgba(52,211,153,0.4)]"
              onClick={() => navigate("/room")}
            >
              <div className="absolute inset-0 bg-gradient-to-r from-emerald-600/20 to-transparent opacity-0 group-hover:opacity-100 transition-opacity"></div>
              <div className="relative z-10 flex items-center gap-4">
                <div className="p-3 bg-emerald-500/20 rounded-lg text-emerald-400 group-hover:scale-110 transition-transform">
                  <MdPeople size={32} />
                </div>
                <div>
                  <div className="text-2xl font-bold text-gray-100 font-sans tracking-wide">
                    Draw with Friend
                  </div>
                  <div className="text-sm text-emerald-200 mt-1">
                    Draw together in real-time
                  </div>
                </div>
              </div>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ModeSelect;
